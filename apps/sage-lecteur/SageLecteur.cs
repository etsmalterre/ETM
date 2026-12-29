// Lecteur Sage : quand un dossier de DOSSIERS est ouvert dans Sage 50 (ex Ciel), envoie à l'API MPS, devant la personne (un panneau) :
// - chaque jour, la petite récupération : les écritures de tous les dossiers de DOSSIERS, en ne relisant que ce qui a changé ;
// - une fois par semaine, la grosse : les écritures relues en entier, et les documents du dossier affiché.
// Pour les écritures, Sage rend un dossier à partir de son chemin, sans changer ce qui est à l'écran.
// Se compile avec le compilateur livré avec Windows (C# 5), en 32 bits comme Sage : voir installer.ps1.
//
// ⚠️ LECTURE SEULE CÔTÉ PROGRAMME : les fonctions de Sage qui écrivent sont des emplacements « _nn » sans nom ni usage.
// Ne jamais les nommer.
// ⚠️ Seuls les dossiers de DOSSIERS sont lus (l'API a sa propre liste, lib/sage-ecritures.ts). Chacun doit avoir été ouvert une fois
// dans Sage sur ce poste : c'est là que Sage note son chemin. Vincent, 2026-12-24 : ETS Malterre et TRM, en lecture ; pas LIVA (plus tard).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[ComImport, Guid("10000001-1000-0002-aeb4-0000e80c11b9"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
public interface ISageApp {
  [return: MarshalAs(UnmanagedType.BStr)] string Name(int t); void _8(); void _9(); void _10(); void _11();
  [return: MarshalAs(UnmanagedType.Interface)] ISageDoc OpenFile([MarshalAs(UnmanagedType.BStr)] string p, [MarshalAs(UnmanagedType.BStr)] string u, [MarshalAs(UnmanagedType.BStr)] string w, int mode);
  void _13(); void _14(); void _15(); void _16(); void _17(); void _18(); void _19();
  [return: MarshalAs(UnmanagedType.Interface)] ISageTable EnumSocietes([MarshalAs(UnmanagedType.VariantBool)] bool reseau);
}
[ComImport, Guid("10000001-1004-0002-aeb4-0000e80c11b9"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
public interface ISageDoc {
  void _7(); [return: MarshalAs(UnmanagedType.BStr)] string Name(); [return: MarshalAs(UnmanagedType.BStr)] string Path(); void _10();
  [return: MarshalAs(UnmanagedType.Interface)] ISageTable OpenTable(int id);
}
[ComImport, Guid("10000001-1001-0002-aeb4-0000e80c11b9"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
public interface ISageTable {
  void _7(); int TableId(); [return: MarshalAs(UnmanagedType.BStr)] string TableName(); [return: MarshalAs(UnmanagedType.BStr)] string TableTitle();
  [return: MarshalAs(UnmanagedType.VariantBool)] bool ReadOnly(); void _12(); int CurN(); int NbN(); int CurUD(); void _16(); void _17();
  [return: MarshalAs(UnmanagedType.VariantBool)] bool Deleted(); void _19(); [return: MarshalAs(UnmanagedType.Struct)] object GetVal(int f);
  void _21(); void _22(); void _23(); void _24(); void _25(); void _26(); void _27(); void _28(); void _29(); void _30(); void _31(); void _32(); void _33(); void _34(); void _35(); void _36();
  [return: MarshalAs(UnmanagedType.VariantBool)] bool First(); [return: MarshalAs(UnmanagedType.VariantBool)] bool Next(); void _39(); void _40();
  [return: MarshalAs(UnmanagedType.VariantBool)] bool ReadN(int n);
}

static class Programme {
  static readonly string[] DOSSIERS = { "Ets Malterre", "Tricotage Malterre" };
  const int TABLE_MOUVEMENTS = 105014, TABLE_LIGNES = 105015;
  const int MVT_NUMERO = 1, MVT_MODIFIE = 44, LIGNE_MOUVEMENT = 1;
  static readonly string[] CHAMPS = { "NumUnic=2", "NumMvt=1", "NumLic=3", "DtEc=4", "CdeJrn=8", "CdeCpt=6", "LibLic=5", "NumPic=10", "MtDeb=13", "MtCred=14", "DtEch=17", "CdeLet=25", "DtLet=26", "CdeAna=21", "Status=29" };
  // APRES_AFFICHAGE : le temps que Sage finisse d'ouvrir le dossier. ABSENTE : personne au clavier depuis ce temps = poste vide.
  // SEMAINE : la grosse récupération revient sept jours après la dernière réussie (Vincent, 2026-12-29), pas un jour fixe.
  static readonly TimeSpan SEMAINE = TimeSpan.FromDays(7), APRES_AFFICHAGE = TimeSpan.FromSeconds(15), APRES_ECHEC = TimeSpan.FromHours(1), ABSENTE = TimeSpan.FromMinutes(3);
  static readonly string Dossier = AppDomain.CurrentDomain.BaseDirectory;

  delegate bool Rappel(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Rappel p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] struct DerniereSaisie { public uint Taille, Quand; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref DerniereSaisie d);

  // Quelqu'un est au clavier ou à la souris : rien ne part devant un poste vide ou verrouillé (Sage resté ouvert la nuit).
  static bool Presente() {
    var d = new DerniereSaisie { Taille = 8 };
    return GetLastInputInfo(ref d) && unchecked((uint)Environment.TickCount - d.Quand) < ABSENTE.TotalMilliseconds;
  }

  static bool Recente(DateTime quand) { return DateTime.Today - quand.Date < SEMAINE; }

  static void Note(string t) {
    try {
      string f = Path.Combine(Dossier, "journal.txt");
      if (File.Exists(f) && new FileInfo(f).Length > 500000) { File.Copy(f, Path.Combine(Dossier, "journal-ancien.txt"), true); File.Delete(f); }
      File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + t + "\r\n", Encoding.UTF8);
    } catch (IOException) { }
  }

  // Les fenêtres de Sage. Lit leurs titres, sans parler à Sage.
  static List<string> Titres() {
    var titres = new List<string>();
    foreach (var pr in Process.GetProcessesByName("WGC")) {
      uint id = (uint)pr.Id;
      EnumWindows((h, l) => {
        uint p; GetWindowThreadProcessId(h, out p);
        if (p == id && IsWindowVisible(h)) { var s = new StringBuilder(400); GetWindowText(h, s, 400); if (s.ToString().StartsWith("Sage 50")) titres.Add(s.ToString()); }
        return true;
      }, IntPtr.Zero);
    }
    return titres;
  }

  static int NumeroSage() { var p = Process.GetProcessesByName("WGC"); return p.Length == 0 ? 0 : p[0].Id; }

  static string Json(object v) {
    if (v == null || v is DBNull) return "null";
    if (v is DateTime) return "\"" + ((DateTime)v).ToString("yyyy-MM-ddTHH:mm:ss") + "\"";
    var s = v as string;
    if (s == null) return v is bool ? ((bool)v ? "true" : "false") : ((IFormattable)v).ToString(null, System.Globalization.CultureInfo.InvariantCulture);
    var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.AppendFormat("\\u{0:x4}", (int)c); else b.Append(c); }
    return b.Append('"').ToString();
  }

  static string Chemin(string nom) {
    string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Ciel", "Applications", "Ciel Gestion Commerciale", "Compl\u00e9ments utilisateur", "Alias");
    // Sage peut poser plusieurs raccourcis vers le même dossier (un par connexion) : seul compte le chemin.
    var chemins = new HashSet<string>();
    foreach (var f in Directory.GetFiles(dir, "* - " + nom + ".SgWgcAlias")) chemins.Add(File.ReadAllText(f, Encoding.GetEncoding(1252)).Trim());
    if (chemins.Count != 1) throw new Exception(chemins.Count == 0 ? "jamais ouvert dans Sage sur ce poste : l'ouvrir une fois" : chemins.Count + " chemins différents trouvés, un seul attendu");
    string c = new List<string>(chemins)[0];
    if (!c.EndsWith("/" + nom + ".SgWgc")) throw new Exception("Chemin inattendu : " + c);
    return c;
  }

  // Ce que la dernière lecture a rendu, par mouvement. Les lignes de Sage sont rangées par N° de mouvement.
  class Memoire {
    public DateTime Complete; public SortedDictionary<int, string> Modifie = new SortedDictionary<int, string>(); public Dictionary<int, List<string>> Lignes = new Dictionary<int, List<string>>();
    public int Nombre { get { int n = 0; foreach (var l in Lignes.Values) n += l.Count; return n; } }
    static string Fichier(string nom) { return Path.Combine(Dossier, "memoire-" + nom + ".txt"); }
    public static Memoire Charger(string nom) {
      try {
        var m = new Memoire(); var t = File.ReadAllLines(Fichier(nom), Encoding.UTF8);
        if (t[0] != "v1 " + string.Join(",", CHAMPS) || t[t.Length - 1] != "fin") return null;
        m.Complete = new DateTime(long.Parse(t[1]));
        for (int i = 2; i < t.Length - 1; i++) { var c = t[i].Split('\t'); int k = int.Parse(c[1]); if (c[0] == "M") m.Modifie[k] = c[2]; else m.Ajouter(k, c[2]); }
        return m;
      } catch (Exception) { return null; }
    }
    public void Ajouter(int mvt, string ligne) { List<string> l; if (!Lignes.TryGetValue(mvt, out l)) Lignes[mvt] = l = new List<string>(); l.Add(ligne); }
    public void Garder(string nom) {
      string f = Fichier(nom);
      using (var o = new StreamWriter(f + ".tmp", false, new UTF8Encoding(false))) {
        o.WriteLine("v1 " + string.Join(",", CHAMPS)); o.WriteLine(Complete.Ticks);
        foreach (var m in Modifie) o.WriteLine("M\t" + m.Key + "\t" + m.Value);
        foreach (var l in Lignes) foreach (var x in l.Value) o.WriteLine("L\t" + l.Key + "\t" + x);
        o.WriteLine("fin");
      }
      File.Copy(f + ".tmp", f, true); File.Delete(f + ".tmp");
    }
  }

  static string LigneCourante(ISageTable t) {
    var o = new StringBuilder("{");
    foreach (var c in CHAMPS) { var kv = c.Split('='); if (o.Length > 1) o.Append(','); o.Append(Json(kv[0])).Append(':').Append(Json(t.GetVal(int.Parse(kv[1])))); }
    return o.Append('}').ToString();
  }
  static int MouvementCourant(ISageTable t) { return Convert.ToInt32(t.GetVal(LIGNE_MOUVEMENT)); }

  // Relit les seuls mouvements modifiés. Faux dès qu'un doute existe : on relit alors tout.
  static bool MettreAJour(Memoire m, SortedDictionary<int, string> modifie, ISageTable t, int nb, out int relus) {
    relus = 0; var aRelire = new List<int>();
    foreach (var x in modifie) { string v; if (!m.Modifie.TryGetValue(x.Key, out v) || v != x.Value) aRelire.Add(x.Key); }
    foreach (int k in new List<int>(m.Lignes.Keys)) if (!modifie.ContainsKey(k)) m.Lignes.Remove(k);
    if (aRelire.Count > 500) return false;
    foreach (int mvt in aRelire) {
      m.Lignes.Remove(mvt); int bas = 1, haut = nb;
      while (bas < haut) { int mi = (bas + haut) / 2; if (!t.ReadN(mi)) return false; if (MouvementCourant(t) < mvt) bas = mi + 1; else haut = mi; }
      if (nb == 0 || !t.ReadN(bas) || MouvementCourant(t) != mvt) return false;
      do m.Ajouter(mvt, LigneCourante(t)); while (t.Next() && MouvementCourant(t) == mvt);
      relus++;
    }
    m.Modifie = modifie;
    return m.Nombre == nb;
  }

  // Le dossier entier, en JSON. `quoi` dit comment il a été obtenu.
  static string Lire(string nom, bool tout, out string quoi, out int nombre) {
    string chemin = Chemin(nom);
    // Créer l'objet sans Sage ouvert démarrerait Sage : on revérifie au dernier moment.
    if (Titres().Count == 0) throw new Exception("Sage n'est plus ouvert.");
    object app = null, doc = null, mvts = null, lignes = null;
    try {
      app = Activator.CreateInstance(Type.GetTypeFromProgID("CielGestionCommerciale.Application", true));
      doc = ((ISageApp)app).OpenFile(chemin, "", "", 0);
      if (doc == null) throw new Exception("Sage n'a pas ouvert le dossier.");
      if (((ISageDoc)doc).Name().IndexOf(nom, StringComparison.Ordinal) < 0) throw new Exception("Sage a rendu un autre dossier.");
      var tm = (ISageTable)(mvts = ((ISageDoc)doc).OpenTable(TABLE_MOUVEMENTS));
      var modifie = new SortedDictionary<int, string>();
      if (tm.NbN() > 0 && tm.First()) do modifie[Convert.ToInt32(tm.GetVal(MVT_NUMERO))] = Json(tm.GetVal(MVT_MODIFIE)); while (tm.Next());
      if (modifie.Count != tm.NbN()) throw new Exception("Lecture incomplète des mouvements.");
      var t = (ISageTable)(lignes = ((ISageDoc)doc).OpenTable(TABLE_LIGNES));
      nombre = t.NbN(); int relus = 0;
      var m = tout ? null : Memoire.Charger(nom);
      if (m != null && Recente(m.Complete)) { // sinon tout est relu : c'est là qu'un lettrage se voit, il ne change pas la date du mouvement
        if (MettreAJour(m, modifie, t, nombre, out relus)) quoi = relus + " mouvement(s) relu(s)";
        else { m = null; quoi = "tout relu (doute)"; }
      } else { m = null; quoi = "tout relu"; }
      if (m == null) {
        m = new Memoire { Complete = DateTime.Now, Modifie = modifie }; int n = 0;
        if (nombre > 0 && t.First()) do { m.Ajouter(MouvementCourant(t), LigneCourante(t)); n++; } while (n < nombre && t.Next());
        if (n != nombre) throw new Exception("Lecture incomplète : " + n + " lignes sur " + nombre + ".");
      }
      var o = new StringBuilder("{\"dossier\":" + Json(nom) + ",\"attendu\":" + nombre + ",\"lignes\":["); bool premier = true;
      foreach (var k in modifie.Keys) { List<string> l; if (m.Lignes.TryGetValue(k, out l)) foreach (var x in l) { if (!premier) o.Append(','); o.Append(x); premier = false; } }
      m.Garder(nom);
      return o.Append("]}").ToString();
    } finally {
      foreach (var x in new[] { lignes, mvts, doc, app }) if (x != null) Marshal.ReleaseComObject(x);
    }
  }

  // Poste vers ETM. Rend le code HTTP ; `reponse` porte son texte.
  static int Poster(string route, string json, out string reponse) {
    var c = File.ReadAllLines(Path.Combine(Dossier, "config.txt")); // ligne 1 : adresse de l'API, ligne 2 : clé
    ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
    var q = (HttpWebRequest)WebRequest.Create(c[0].Trim().TrimEnd('/') + "/api/sage/" + route);
    q.Method = "POST"; q.ContentType = "application/json"; q.Timeout = 60000; q.Headers["x-sage-token"] = c[1].Trim();
    var b = Encoding.UTF8.GetBytes(json);
    try {
      using (var s = q.GetRequestStream()) s.Write(b, 0, b.Length);
      using (var r = (HttpWebResponse)q.GetResponse()) using (var l = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) { reponse = l.ReadToEnd(); return (int)r.StatusCode; }
    } catch (WebException e) {
      if (e.Response == null) throw new Exception("ETM ne répond pas (" + e.Message + ")");
      using (var l = new StreamReader(e.Response.GetResponseStream(), Encoding.UTF8)) { reponse = l.ReadToEnd(); return (int)((HttpWebResponse)e.Response).StatusCode; }
    }
  }

  static string Envoyer(string nom, string json, int nombre) {
    string empreinte, reponse;
    using (var h = System.Security.Cryptography.SHA256.Create()) empreinte = BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(json))).Replace("-", "").ToLowerInvariant();
    int code = Poster("inchange", "{\"dossier\":" + Json(nom) + ",\"attendu\":" + nombre + ",\"empreinte\":\"" + empreinte + "\"}", out reponse);
    if (code == 200) return "ETM était déjà à jour";
    if (code != 409) throw new Exception("refusé par ETM : " + reponse);
    code = Poster("ecritures", json.Substring(0, json.Length - 1) + ",\"empreinte\":\"" + empreinte + "\"}", out reponse);
    if (code != 200) throw new Exception("refusé par ETM : " + reponse);
    return "envoyé à ETM";
  }

  // Un passage complet, dans un processus à part : si Sage ne répond pas, seul ce processus est arrêté.
  // Un dossier qui échoue n'empêche pas les autres.
  static int UnPassage(bool tout) {
    int code = 0;
    foreach (string nom in DOSSIERS) {
      try {
        if (Titres().Count == 0) { Note("rien à lire : Sage n'est pas ouvert"); return 2; }
        string quoi; int nombre; var w = Stopwatch.StartNew();
        string json = Lire(nom, tout, out quoi, out nombre); long lu = w.ElapsedMilliseconds;
        Note(nom + " : " + nombre + " lignes, " + quoi + ", " + lu + " ms, " + Envoyer(nom, json, nombre));
      } catch (Exception e) { code = 1; Note(nom + " : ÉCHEC, " + e.Message); }
    }
    return code;
  }

  // Essai sur UN dossier nommé : une lecture, rien d'envoyé, l'état de Sage noté avant et après. `quel` : tout | rapide.
  static int Essai(string nom, string sortie, bool tout) {
    string avant = string.Join(" | ", Titres()); int code = 0; string resultat; var w = Stopwatch.StartNew();
    try {
      string quoi; int nombre; string json = Lire(nom, tout, out quoi, out nombre);
      resultat = nombre + " lignes, " + quoi + ", " + w.ElapsedMilliseconds + " ms"; File.WriteAllText(sortie, json, new UTF8Encoding(false));
    } catch (Exception e) { code = 1; resultat = "ÉCHEC : " + e.Message; }
    Thread.Sleep(3000); string apres = string.Join(" | ", Titres());
    Note("ESSAI " + nom + " : " + resultat + "\r\n    avant : " + avant + "\r\n    après : " + apres + (avant == apres ? "  (identique)" : "  ⚠ CHANGÉ"));
    return avant == apres ? code : 3;
  }

  // ---- Les documents (Ecran.cs va les chercher, ETM les range)

  // L'index de Sage : UTF-16, tabulations, guillemets possibles.
  static List<Dictionary<string, string>> Index(Stream f) {
    var r = new List<Dictionary<string, string>>(); string[] tetes = null;
    using (var l = new StreamReader(f, Encoding.Unicode)) while (!l.EndOfStream) {
      var c = l.ReadLine().Split('\t').Select(x => x.Length > 1 && x[0] == '"' && x[x.Length - 1] == '"' ? x.Substring(1, x.Length - 2).Replace("\"\"", "\"") : x).ToArray();
      if (tetes == null) { tetes = c; foreach (var t in new[] { "Nom", "Nom d'origine", "Date du téléchargement", "Code de hachage", "Statut", "Liens" }) if (!tetes.Contains(t)) throw new Exception("l'index de Sage a changé : pas de colonne « " + t + " »"); continue; }
      if (c.Length != tetes.Length) { if (c.Length == 1 && c[0] == "") continue; throw new Exception("ligne illisible dans l'index de Sage"); }
      var d = new Dictionary<string, string>(); for (int i = 0; i < c.Length; i++) d[tetes[i]] = c[i]; r.Add(d);
    }
    return r;
  }

  static string EnvoyerDocuments(string nom, string zip) {
    using (var z = ZipFile.OpenRead(zip)) {
      var index = z.Entries.FirstOrDefault(e => e.Name.Equals("Index.csv", StringComparison.OrdinalIgnoreCase)); if (index == null) throw new Exception("l'archive n'a pas d'index");
      List<Dictionary<string, string>> lignes; using (var f = index.Open()) lignes = Index(f);
      var dedans = new Dictionary<string, ZipArchiveEntry>(); foreach (var e in z.Entries) dedans[e.Name] = e;
      var parHash = new Dictionary<string, ZipArchiveEntry>(); var o = new StringBuilder("{\"dossier\":" + Json(nom) + ",\"documents\":["); int n = 0, lies = 0, sans = 0;
      foreach (var l in lignes) {
        ZipArchiveEntry e; string h = l["Code de hachage"].ToLowerInvariant(); if (!dedans.TryGetValue(l["Nom"], out e)) { sans++; continue; }
        parHash[h] = e; var m = System.Text.RegularExpressions.Regex.Match(l["Liens"], @"(?:^|,)NumMvt\|(\d+)"); DateTime j;
        string date = DateTime.TryParseExact(l["Date du téléchargement"], "dd/MM/yyyy", System.Globalization.CultureInfo.InvariantCulture, 0, out j) ? "\"" + j.ToString("yyyy-MM-dd") + "\"" : "null";
        if (n++ > 0) o.Append(','); if (m.Success) lies++;
        o.Append("{\"empreinte\":\"" + h + "\",\"nom\":" + Json(l["Nom d'origine"]) + ",\"depose\":" + date + ",\"mouvement\":" + (m.Success ? m.Groups[1].Value : "null") + "}");
      }
      if (sans > 0) throw new Exception(sans + " document(s) de l'index ne sont pas dans l'archive");
      string liste = o.Append("]}").ToString(), reponse;
      if (Poster("documents/manquants", liste, out reponse) != 200) throw new Exception("refusé par ETM : " + reponse);
      int envoyes = 0;
      foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(reponse, "[0-9a-f]{32}")) {
        using (var f = parHash[m.Value].Open()) using (var b = new MemoryStream()) { f.CopyTo(b);
          if (Poster("documents/fichier", "{\"empreinte\":\"" + m.Value + "\",\"contenu\":\"" + Convert.ToBase64String(b.ToArray()) + "\"}", out reponse) != 200) throw new Exception("fichier refusé par ETM : " + reponse); }
        envoyes++;
      }
      if (Poster("documents", liste, out reponse) != 200) throw new Exception("refusé par ETM : " + reponse);
      return n + " documents, " + lies + " liés à une écriture, " + envoyes + " nouveaux envoyés";
    }
  }

  static int Documents(string nom, bool refaire) {
    var w = Stopwatch.StartNew(); string zip = null;
    try {
      if (Array.IndexOf(DOSSIERS, nom) < 0) throw new Exception("dossier non autorisé");
      zip = Ecran.Archive(NumeroSage(), nom, refaire, Ecran.Telechargements(), x => Note(nom + " : " + x)); long lu = w.ElapsedMilliseconds;
      Note(nom + " : " + EnvoyerDocuments(nom, zip) + ", " + lu + " ms dans Sage"); File.Delete(zip); // celui qu'on vient de télécharger ; Sage garde son archive
      return 0;
    } catch (TimeoutException e) { Note(nom + " : DOCUMENTS, ÉCHEC, " + e.Message); return 4; }
    catch (Exception e) { Note(nom + " : DOCUMENTS, ÉCHEC, " + e.Message + (zip != null ? " (archive gardée : " + zip + ")" : "")); return 1; }
  }

  // ---- Le dernier essai de chaque chose : « ecritures » (tous les dossiers ensemble, une fois par jour) et « documents-<nom> »
  // (chaque dossier, une fois par semaine). Après un échec, un seul autre essai, une heure plus tard, puis le lendemain.
  static string FichierJour(string cle) { return Path.Combine(Dossier, cle + ".txt"); }
  static bool DernierEssai(string cle, out DateTime quand, out bool fait, out int essais) {
    quand = DateTime.MinValue; fait = false; essais = 0;
    try {
      var c = File.ReadAllText(FichierJour(cle)).Split('|'); // date et heure du dernier essai | fait ou échec | nombre d'essais ce jour-là
      if (c.Length != 3 || !DateTime.TryParse(c[0], out quand) || !int.TryParse(c[2], out essais)) return false;
      fait = c[1] == "fait"; return true;
    } catch (IOException) { return false; }
  }
  static bool FaitAujourdhui(string cle) { DateTime q; bool fait; int n; return DernierEssai(cle, out q, out fait, out n) && fait && q.Date == DateTime.Today; }
  static bool AFaire(string cle, bool chaqueSemaine) {
    DateTime q; bool fait; int n; if (!DernierEssai(cle, out q, out fait, out n)) return true;
    if (fait) return chaqueSemaine ? !Recente(q) : q.Date != DateTime.Today;
    return q.Date != DateTime.Today || (n < 2 && DateTime.Now > q + APRES_ECHEC);
  }
  // Vrai si le prochain passage relira en entier au moins un dossier (la règle de Lire) : pour l'annoncer à la personne.
  static bool RelectureComplete() {
    foreach (string nom in DOSSIERS) {
      try { var l = File.ReadLines(Path.Combine(Dossier, "memoire-" + nom + ".txt"), Encoding.UTF8).Take(2).ToArray(); if (l.Length < 2 || !Recente(new DateTime(long.Parse(l[1])))) return true; }
      catch (Exception) { return true; }
    }
    return false;
  }
  static bool Reessaiera(string cle) { DateTime q; bool fait; int n; return DernierEssai(cle, out q, out fait, out n) && q.Date == DateTime.Today && !fait && n < 2; }
  static void Marquer(string cle, int code) {
    DateTime q; bool fait; int n; int essais = (DernierEssai(cle, out q, out fait, out n) && q.Date == DateTime.Today) ? n + 1 : 1;
    if (code == 4) essais = 2; // Sage s'est figé : plus rien aujourd'hui
    File.WriteAllText(FichierJour(cle), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "|" + (code == 0 ? "fait" : "échec") + "|" + essais);
  }
  static string Etat(string cle, bool chaqueSemaine) {
    DateTime q; bool fait; int n; if (!DernierEssai(cle, out q, out fait, out n)) return "pas encore";
    return (q.Date == DateTime.Today ? "aujourd'hui" : "le " + q.ToString("dd/MM")) + " à " + q.ToString("HH:mm") + (!fait ? ", sans succès" : chaqueSemaine ? ", prochains à partir du " + (q.Date + SEMAINE).ToString("dd/MM") : "");
  }
  static string De(string nom) { return ("AEIOUYaeiouyÉé".IndexOf(nom[0]) >= 0 ? "d'" : "de ") + nom; }

  // Le travail dans un autre processus : si Sage ne répond pas, seul celui-là est arrêté.
  static int Enfant(string arguments, int delai) {
    try {
      using (var p = Process.Start(new ProcessStartInfo(Application.ExecutablePath, arguments) { UseShellExecute = false })) {
        if (p.WaitForExit(delai)) return p.ExitCode; p.Kill(); Note("ÉCHEC : Sage ne répond pas depuis " + delai / 60000 + " minutes"); return 4;
      }
    } catch (Exception e) { Note("ÉCHEC : " + e.Message); return 1; }
  }

  // ---- Ce que la personne voit. Les mêmes mots pour le vrai passage et pour --apercu.
  // `complete` : les écritures seront relues en entier.
  static Panneau Ouvrir(IntPtr sage, string nom, bool ecritures, bool documents, bool complete) {
    var etapes = new List<string>();
    if (ecritures) etapes.Add((complete ? "Toutes les écritures" : "Écritures nouvelles") + " des deux sociétés");
    if (documents) etapes.Add("Documents (PDF) " + De(nom));
    // Mesuré sur le PC de Vincent le 2026-12-29 : 15 s d'attente, écritures 12 s (100 s relues en entier), documents 50 s.
    int s = 15 + (!ecritures ? 0 : complete ? 100 : 12) + (documents ? 50 : 0);
    string duree = s < 45 ? "une trentaine de secondes" : s < 90 ? "environ une minute" : s < 150 ? "environ deux minutes" : "deux à trois minutes";
    var p = new Panneau((sage != IntPtr.Zero ? Screen.FromHandle(sage) : Screen.PrimaryScreen).WorkingArea, "Je récupère les données de Sage pour ETM",
      (s < 90 ? "" : "C'est la grande récupération de la semaine. ") + "Ne touche pas à Sage pendant ce temps : " + duree + ". Je te préviens dès que c'est fini.", etapes.ToArray());
    p.Show(); return p;
  }
  // `rate` : null, « ecritures » ou « documents ». Un échec ne demande rien à la personne : ni rouge, ni alarme.
  static void Conclure(Panneau p, string rate, bool encore) {
    if (rate == null) p.Finir("C'est terminé", "Tu peux reprendre ton travail dans Sage.", 15);
    else p.Finir(rate == "ecritures" ? "Ça n'a pas marché cette fois" : "Les documents n'ont pas pu être récupérés",
      "Rien de grave et rien à faire : tu peux travailler normalement dans Sage. Je réessaierai " + (encore ? "dans une heure." : "demain."), 30);
  }

  // La récupération, devant la personne : les écritures de tous les dossiers, puis les documents du dossier affiché.
  // Les écritures d'abord : elles disent aussi que Sage va bien. Sans elles, les documents attendent le prochain essai.
  // `tout` : les écritures sont relues en entier même si la semaine n'est pas passée (« Tout récupérer maintenant »).
  static NotifyIcon icone; static bool occupe;
  static void Collecter(string nom, bool ecritures, bool documents, DateTime pasAvant, bool tout) {
    occupe = true; icone.Text = "Lecteur Sage : récupération en cours";
    var p = Ouvrir(Ecran.Fenetre(NumeroSage()), nom, ecritures, documents, ecritures && (tout || RelectureComplete()));
    var ui = SynchronizationContext.Current;
    ThreadPool.QueueUserWorkItem(_ => {
      var attente = pasAvant - DateTime.Now; if (attente > TimeSpan.Zero) Thread.Sleep(attente);
      int i = 0; string rate = null;
      if (ecritures) {
        int n = i++; ui.Post(x => p.Etape(n, Panneau.EN_COURS), null);
        int code = Enfant(tout ? "--une-fois tout" : "--une-fois", 600000); Marquer("ecritures", code); if (code != 0) rate = "ecritures";
        ui.Post(x => p.Etape(n, code == 0 ? Panneau.FAIT : Panneau.ECHEC), null);
      }
      if (documents) {
        int n = i++;
        if (rate != null) ui.Post(x => p.Etape(n, Panneau.REMIS), null);
        else {
          ui.Post(x => p.Etape(n, Panneau.EN_COURS), null);
          int code = Enfant("--documents \"" + nom + "\"", 900000); Marquer("documents-" + nom, code); if (code != 0) rate = "documents";
          ui.Post(x => p.Etape(n, code == 0 ? Panneau.FAIT : Panneau.ECHEC), null);
        }
      }
      bool encore = rate != null && Reessaiera(rate == "ecritures" ? rate : "documents-" + nom);
      ui.Post(x => {
        occupe = false; icone.Text = "Lecteur Sage : " + (rate == null ? "à jour à " : "échec à ") + DateTime.Now.ToString("HH:mm");
        Conclure(p, rate, encore);
      }, null);
    });
  }

  // Près de l'horloge, l'icône de Sage (Vincent, 2026-12-29 : « c'est un connecteur Sage » ; Tricobot reste sur le panneau).
  // Prise dans le programme de Sage installé sur ce poste : rien de Sage n'est copié ici. Null si on ne le trouve pas.
  static Icon IconeSage() {
    try {
      string clsid = Microsoft.Win32.Registry.GetValue(@"HKEY_CLASSES_ROOT\CielGestionCommerciale.Application\CLSID", "", null) as string;
      string exe = clsid == null ? null : Microsoft.Win32.Registry.GetValue(@"HKEY_CLASSES_ROOT\CLSID\" + clsid + @"\LocalServer32", "", null) as string;
      int i = exe == null ? -1 : exe.IndexOf(".exe", StringComparison.OrdinalIgnoreCase); if (i < 0) return null;
      exe = exe.Substring(0, i + 4).Trim().Trim('"');
      return File.Exists(exe) ? Icon.ExtractAssociatedIcon(exe) : null;
    } catch (Exception) { return null; }
  }

  // Montre le panneau sans toucher à Sage ni à ETM : --apercu [petite] [echec]. Sans « petite », la grosse récupération.
  static int Apercu(bool petite, bool echec) {
    var p = Ouvrir(IntPtr.Zero, DOSSIERS[0], true, !petite, !petite); int t = 0, dernier = petite ? 0 : 1;
    var h = new System.Windows.Forms.Timer { Interval = 4000 };
    h.Tick += (s, e) => {
      if (t > 0) p.Etape(t - 1, t - 1 == dernier && echec ? Panneau.ECHEC : Panneau.FAIT);
      if (t <= dernier) p.Etape(t++, Panneau.EN_COURS);
      else { h.Stop(); Conclure(p, !echec ? null : petite ? "ecritures" : "documents", true); }
    };
    p.FormClosed += (s, e) => Application.Exit(); h.Start(); Application.Run();
    return 0;
  }

  [STAThread]
  static int Main(string[] args) {
    if (args.Length > 0 && args[0] == "--une-fois") return UnPassage(args.Contains("tout"));
    if (args.Length >= 2 && args[0] == "--documents") return Documents(args[1], !args.Contains("sans-refaire"));
    if (args.Length == 4 && args[0] == "--essai") return Essai(args[1], args[2], args[3] == "tout");
    // Net à l'écran pour ce qui s'affiche ; pas pour les passages ci-dessus, où Ecran.cs compare des positions à l'écran.
    SetProcessDPIAware(); Application.EnableVisualStyles();
    if (args.Length > 0 && args[0] == "--apercu") return Apercu(args.Contains("petite"), args.Contains("echec"));
    if (args.Length > 0 && args[0] == "--etat") { // ce que ferait le prochain passage, sans rien faire : LecteurSage.exe --etat | more
      // un programme sans console : on écrit dans la sortie telle qu'elle est redirigée
      using (var o = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
        o.WriteLine("écritures : " + (AFaire("ecritures", false) ? "à faire maintenant" : "pas maintenant") + " (dernier essai : " + Etat("ecritures", false) + "), " + (RelectureComplete() ? "relues en entier" : "ce qui a changé seulement"));
        foreach (var d in DOSSIERS) o.WriteLine("documents " + De(d) + " : " + (AFaire("documents-" + d, true) ? "à faire maintenant" : "pas maintenant") + " (dernier essai : " + Etat("documents-" + d, true) + ")");
      }
      return 0;
    }
    bool seul; using (var verrou = new Mutex(true, "MalterreLecteurSage", out seul)) {
      if (!seul) return 0;
      var menu = new ContextMenuStrip();
      var cles = new[] { "ecritures" }.Concat(DOSSIERS.Select(d => "documents-" + d)).ToArray();
      foreach (var c in cles) menu.Items.Add(c).Enabled = false;
      menu.Opening += (s, e) => { for (int i = 0; i < cles.Length; i++) menu.Items[i].Text = (i == 0 ? "Écritures" : "Documents " + De(DOSSIERS[i - 1])) + " : " + Etat(cles[i], i > 0); };
      menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add("Tout récupérer maintenant", null, (s, e) => {
        int sage = NumeroSage(); string nom = sage == 0 ? null : Ecran.DossierLibre(sage);
        if (nom != null && Array.IndexOf(DOSSIERS, nom) >= 0 && !occupe) Collecter(nom, true, true, DateTime.Now, true);
        else icone.ShowBalloonTip(6000, "Lecteur Sage", occupe ? "Une récupération est déjà en cours." : "Ouvre Ets Malterre ou Tricotage Malterre dans Sage, ferme les fenêtres de travail, puis réessaie.", ToolTipIcon.Warning);
      });
      menu.Items.Add("Voir le journal", null, (s, e) => { string f = Path.Combine(Dossier, "journal.txt"); if (File.Exists(f)) Process.Start("notepad.exe", "\"" + f + "\""); });
      menu.Items.Add("Quitter", null, (s, e) => Application.Exit());
      var tete = Panneau.Mascotte(32) as Bitmap;
      icone = new NotifyIcon { Icon = IconeSage() ?? (tete != null ? Icon.FromHandle(tete.GetHicon()) : SystemIcons.Information), Text = "Lecteur Sage : attend Sage", ContextMenuStrip = menu, Visible = true };
      SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
      int vu = 0; string affiche = null; DateTime depuis = DateTime.MinValue;
      var horloge = new System.Windows.Forms.Timer { Interval = 3000 };
      horloge.Tick += (s, e) => {
        if (occupe) return;
        int sage = NumeroSage();
        if (sage == 0) { if (vu != 0) { vu = 0; icone.Text = "Lecteur Sage : attend Sage"; } affiche = null; return; }
        vu = sage;
        // Le dossier affiché, Sage à l'accueil et libre : une saisie ouverte, et on attend qu'elle soit refermée.
        string nom = Ecran.DossierLibre(sage);
        if (nom == null || Array.IndexOf(DOSSIERS, nom) < 0) { affiche = null; return; }
        if (nom != affiche) { affiche = nom; depuis = DateTime.Now; return; } // vu une première fois : on attend de le revoir
        if (!Presente()) return;
        bool ecritures = AFaire("ecritures", false), documents = AFaire("documents-" + nom, true) && (ecritures || FaitAujourdhui("ecritures"));
        if (ecritures || documents) Collecter(nom, ecritures, documents, depuis + APRES_AFFICHAGE, false);
      };
      horloge.Start(); Note("démarré");
      Application.Run();
      icone.Visible = false; Note("arrêté");
    }
    return 0;
  }
}

// Le panneau qui dit à la personne ce qui se passe : en bas à droite de l'écran de Sage, au-dessus de tout, sans lui prendre
// la main. Couleurs de Malterre (bleu marine, or). Il reste pendant le travail ; à la fin il se ferme tout seul, ou d'un clic.
class Panneau : Form {
  public const int A_VENIR = 0, EN_COURS = 1, FAIT = 2, ECHEC = 3, REMIS = 4;
  static readonly Color MARINE = Color.FromArgb(0x14, 0x3D, 0x6B), OR = Color.FromArgb(0xF2, 0xB8, 0x0A), PALE = Color.FromArgb(0xC5, 0xD3, 0xE4);
  readonly Rectangle zone; readonly string[] etapes; readonly float echelle; readonly List<Label> pile = new List<Label>(); readonly int gauche;
  readonly Label titre, consigne, temps; readonly Label[] lignes; readonly Font normal = new Font("Segoe UI", 10f), gras = new Font("Segoe UI", 10f, FontStyle.Bold);
  readonly System.Windows.Forms.Timer horloge = new System.Windows.Forms.Timer { Interval = 1000 }; readonly DateTime debut = DateTime.Now; DateTime fermeture = DateTime.MaxValue;
  protected override bool ShowWithoutActivation { get { return true; } }
  // sans activation, hors de la barre des tâches, au-dessus de tout
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; return p; } }
  int P(int v) { return (int)Math.Round(v * echelle); }
  /// Tricobot (tricobot.png, copie de apps/gmail-extension/static/icons/tricobot-128.png, rangée dans le programme par installer.ps1). Null s'il manque.
  public static Image Mascotte(int cote) {
    try {
      using (var f = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("tricobot.png")) {
        if (f == null) return null;
        using (var source = Image.FromStream(f)) { var b = new Bitmap(cote, cote); using (var g = Graphics.FromImage(b)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(source, 0, 0, cote, cote); } return b; }
      }
    } catch (Exception) { return null; }
  }
  void Fermer() { if (fermeture != DateTime.MaxValue) Close(); }
  Label Texte(string t, Font police, Color couleur, int apres) {
    var l = new Label { Text = t, Font = police, ForeColor = couleur, AutoSize = false, UseMnemonic = false, Tag = apres };
    l.Click += (s, e) => Fermer(); Controls.Add(l); pile.Add(l); return l;
  }

  public Panneau(Rectangle zone, string titre0, string consigne0, string[] etapes) {
    this.zone = zone; this.etapes = etapes; using (var g = Graphics.FromHwnd(IntPtr.Zero)) echelle = g.DpiX / 96f;
    FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; ShowInTaskbar = false; BackColor = MARINE; AutoScaleMode = AutoScaleMode.None;
    Controls.Add(new Panel { BackColor = OR, Bounds = new Rectangle(0, 0, P(6), 4000) });
    var tricobot = Mascotte(P(64)); gauche = P(tricobot != null ? 102 : 26);
    if (tricobot != null) { var image = new PictureBox { Image = tricobot, Bounds = new Rectangle(P(22), P(16), P(64), P(64)) }; image.Click += (s, e) => Fermer(); Controls.Add(image); }
    Texte("LECTEUR SAGE", new Font("Segoe UI", 8f, FontStyle.Bold), OR, 4);
    titre = Texte(titre0, new Font("Segoe UI", 13f, FontStyle.Bold), Color.White, 6); consigne = Texte(consigne0, normal, Color.White, 14);
    lignes = new Label[etapes.Length]; for (int i = 0; i < etapes.Length; i++) lignes[i] = Texte("", normal, PALE, i == etapes.Length - 1 ? 14 : 5);
    temps = Texte("Commencé il y a 0:00", new Font("Segoe UI", 8.5f), PALE, 0);
    for (int i = 0; i < etapes.Length; i++) Etape(i, A_VENIR);
    Click += (s, e) => Fermer(); FormClosed += (s, e) => horloge.Dispose();
    horloge.Tick += (s, e) => {
      if (DateTime.Now >= fermeture) { Close(); return; }
      if (fermeture == DateTime.MaxValue) { var d = DateTime.Now - debut; temps.Text = "Commencé il y a " + (int)d.TotalMinutes + ":" + d.Seconds.ToString("00"); }
    };
    horloge.Start();
  }

  public void Etape(int i, int etat) {
    if (IsDisposed) return; var l = lignes[i]; string n = etapes[i];
    l.Text = etat == EN_COURS ? "►  " + n + "…" : etat == FAIT ? "✓  " + n : etat == ECHEC ? "✕  " + n + " : pas cette fois" : etat == REMIS ? "○  " + n + " : remis à plus tard" : "○  " + n;
    l.Font = etat == EN_COURS ? gras : normal; l.ForeColor = etat == EN_COURS || etat == FAIT ? Color.White : PALE;
    Ranger();
  }
  public void Finir(string t, string c, int secondes) {
    if (IsDisposed) return;
    titre.Text = t; consigne.Text = c; temps.Text = "Ce message se ferme tout seul, ou d'un clic."; fermeture = DateTime.Now.AddSeconds(secondes); Ranger();
  }
  void Ranger() {
    int dedans = P(404), large = gauche + dedans + P(20), y = P(16);
    foreach (var l in pile) {
      var s = TextRenderer.MeasureText(l.Text, l.Font, new Size(dedans, 0), TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
      l.Bounds = new Rectangle(gauche, y, dedans, s.Height + 2); y += l.Height + P((int)l.Tag);
    }
    y = Math.Max(y, P(16 + 64)) + P(16); // jamais plus bas que Tricobot
    Bounds = new Rectangle(zone.Right - large - P(16), zone.Bottom - y - P(16), large, y);
  }
}
