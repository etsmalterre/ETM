// Lecteur Sage : dès que Sage 50 (ex Ciel) est démarré, lit les écritures des dossiers de DOSSIERS et les envoie à l'API MPS.
// La personne n'a rien à ouvrir : Sage rend un dossier à partir de son chemin, sans changer ce qui est à l'écran.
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
  static readonly TimeSpan ENTRE_COMPLETES = TimeSpan.FromHours(20), APRES_OUVERTURE = TimeSpan.FromSeconds(60), ENTRE_LECTURES = TimeSpan.FromMinutes(30), APRES_ECHEC = TimeSpan.FromMinutes(5);
  static readonly string Dossier = AppDomain.CurrentDomain.BaseDirectory;

  delegate bool Rappel(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Rappel p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);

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
      if (m != null && DateTime.Now - m.Complete < ENTRE_COMPLETES) {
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
  static int UnPassage() {
    int code = 0;
    foreach (string nom in DOSSIERS) {
      try {
        if (Titres().Count == 0) { Note("rien à lire : Sage n'est pas ouvert"); return 2; }
        string quoi; int nombre; var w = Stopwatch.StartNew();
        string json = Lire(nom, false, out quoi, out nombre); long lu = w.ElapsedMilliseconds;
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

  // Une fois par jour et par dossier (Vincent, 2026-12-24) ; après un échec, un seul autre essai, une heure plus tard.
  static string FichierJour(string nom) { return Path.Combine(Dossier, "documents-" + nom + ".txt"); }
  static bool AFaire(string nom) {
    string f = FichierJour(nom); if (!File.Exists(f)) return true;
    var c = File.ReadAllText(f).Split('|'); DateTime quand; int essais; // date et heure du dernier essai | fait ou échec | nombre d'essais du jour
    if (c.Length != 3 || !DateTime.TryParse(c[0], out quand) || !int.TryParse(c[2], out essais) || quand.Date != DateTime.Today) return true;
    return c[1] == "échec" && essais < 2 && DateTime.Now > quand.AddHours(1);
  }
  static void Marquer(string nom, int code) {
    string f = FichierJour(nom); int essais = 1; if (File.Exists(f)) { var c = File.ReadAllText(f).Split('|'); DateTime q; int n; if (c.Length == 3 && DateTime.TryParse(c[0], out q) && q.Date == DateTime.Today && int.TryParse(c[2], out n)) essais = n + 1; }
    if (code == 4) essais = 2; // Sage s'est figé : plus rien aujourd'hui
    File.WriteAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "|" + (code == 0 ? "fait" : "échec") + "|" + essais);
  }

  static void Recuperer(string nom) {
    if (occupe) return;
    occupe = true; icone.Text = "Lecteur Sage : récupère les documents";
    icone.ShowBalloonTip(8000, "Documents de Sage", "Je récupère les documents de " + nom + ". Une fenêtre va s'ouvrir dans Sage puis se refermer : ne touche à rien pendant une minute.", ToolTipIcon.Info);
    var ui = SynchronizationContext.Current;
    ThreadPool.QueueUserWorkItem(_ => {
      int code = Enfant("--documents \"" + nom + "\"", 900000); Marquer(nom, code);
      ui.Post(__ => { occupe = false; icone.Text = "Lecteur Sage : documents " + (code == 0 ? "à jour à " : "en échec à ") + DateTime.Now.ToString("HH:mm");
        icone.ShowBalloonTip(5000, "Documents de Sage", code == 0 ? "C'est fait, tu peux continuer." : "Ça n'a pas marché cette fois. Tu peux continuer à travailler.", code == 0 ? ToolTipIcon.Info : ToolTipIcon.Warning); }, null);
    });
  }

  // Le travail dans un autre processus : si Sage ne répond pas, seul celui-là est arrêté.
  static int Enfant(string arguments, int delai) {
    try {
      using (var p = Process.Start(new ProcessStartInfo(Application.ExecutablePath, arguments) { UseShellExecute = false })) {
        if (p.WaitForExit(delai)) return p.ExitCode; p.Kill(); Note("ÉCHEC : Sage ne répond pas depuis " + delai / 60000 + " minutes"); return 4;
      }
    } catch (Exception e) { Note("ÉCHEC : " + e.Message); return 1; }
  }

  static NotifyIcon icone; static bool lu; static int vu; static DateTime prochaine; static bool occupe;
  static void Passer() {
    if (occupe) return;
    occupe = true; icone.Text = "Lecteur Sage : lecture en cours";
    var ui = SynchronizationContext.Current;
    ThreadPool.QueueUserWorkItem(_ => {
      int code = Enfant("--une-fois", 600000); lu = code == 0;
      ui.Post(__ => {
        occupe = false; prochaine = DateTime.Now + (code == 0 ? ENTRE_LECTURES : APRES_ECHEC);
        icone.Text = "Lecteur Sage : " + (code == 0 ? "à jour à " : code == 2 ? "Sage fermé, vu à " : "échec à ") + DateTime.Now.ToString("HH:mm");
      }, null);
    });
  }

  [STAThread]
  static int Main(string[] args) {
    if (args.Length > 0 && args[0] == "--une-fois") return UnPassage();
    if (args.Length >= 2 && args[0] == "--documents") return Documents(args[1], !args.Contains("sans-refaire"));
    if (args.Length == 4 && args[0] == "--essai") return Essai(args[1], args[2], args[3] == "tout");
    bool seul; using (var verrou = new Mutex(true, "MalterreLecteurSage", out seul)) {
      if (!seul) return 0;
      Application.EnableVisualStyles();
      var menu = new ContextMenuStrip();
      menu.Items.Add("Lire maintenant", null, (s, e) => Passer());
      menu.Items.Add("Récupérer les documents", null, (s, e) => {
        int sage = NumeroSage(); string nom = sage == 0 ? null : Ecran.DossierLibre(sage);
        if (nom != null && Array.IndexOf(DOSSIERS, nom) >= 0 && !occupe) Recuperer(nom);
        else icone.ShowBalloonTip(6000, "Documents de Sage", occupe ? "Une lecture est en cours, réessaie dans une minute." : "Ouvre Ets Malterre ou Tricotage Malterre dans Sage, ferme les fenêtres de travail, puis réessaie.", ToolTipIcon.Warning);
      });
      menu.Items.Add("Voir le journal", null, (s, e) => { string f = Path.Combine(Dossier, "journal.txt"); if (File.Exists(f)) Process.Start("notepad.exe", "\"" + f + "\""); });
      menu.Items.Add("Quitter", null, (s, e) => Application.Exit());
      icone = new NotifyIcon { Icon = SystemIcons.Information, Text = "Lecteur Sage : attend Sage", ContextMenuStrip = menu, Visible = true };
      SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
      var horloge = new System.Windows.Forms.Timer { Interval = 10000 };
      horloge.Tick += (s, e) => {
        // Un autre numéro = Sage a été redémarré. Une fenêtre de Sage qui brouille un instant les titres ne compte pas.
        int sage = NumeroSage(); bool ouvert = sage != 0 && Titres().Count > 0;
        if (ouvert && sage != vu) { vu = sage; lu = false; prochaine = DateTime.Now + APRES_OUVERTURE; }
        if (sage == 0 && vu != 0) { vu = 0; if (!occupe) icone.Text = "Lecteur Sage : attend Sage"; }
        if (ouvert && DateTime.Now >= prochaine) Passer();
        else if (ouvert && lu && !occupe) { // les écritures d'abord : elles disent aussi que Sage va bien
          string nom = Ecran.DossierLibre(sage); if (nom != null && Array.IndexOf(DOSSIERS, nom) >= 0 && AFaire(nom)) Recuperer(nom);
        }
      };
      horloge.Start(); Note("démarré");
      Application.Run();
      icone.Visible = false; Note("arrêté");
    }
    return 0;
  }
}
