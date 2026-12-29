// Les documents de Sage Business Docs. Sage n'offre qu'un écran pour les sortir : on en appuie les boutons,
// par leur nom exact ou leur identifiant dans la page, sans souris ni clavier.
// ⚠️ « Supprimer mes fichiers » est dans la même fenêtre. Seuls les boutons de PERMIS peuvent être appuyés.
using System; using System.Collections.Generic; using System.IO; using System.Linq; using System.Runtime.InteropServices; using System.Text; using System.Threading; using Accessibility;

// UI Automation native (UIAutomationCore) : la version .NET ne sait pas « appuyer » sur un élément qui n'est pas un vrai bouton.
[ComImport, Guid("30CBE57D-D9D0-452A-AB13-7AC5AC4825EE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUia { void a3(); void a4(); void a5(); IElt ElementFromHandle(IntPtr h);
  void a7(); void a8(); void a9(); void a10(); void a11(); void a12(); void a13(); void a14(); void a15(); void a16(); void a17(); void a18(); void a19(); void a20();
  [return: MarshalAs(UnmanagedType.IUnknown)] object CreateTrueCondition(); }
[ComImport, Guid("D22108AA-8AC5-49A5-837B-37BBB3D7591E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IElt { void b3(); void b4(); void b5(); IElts FindAll(int portee, [MarshalAs(UnmanagedType.IUnknown)] object condition);
  void b7(); void b8(); void b9(); [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValue(int prop);
  void b11(); void b12(); void b13(); void b14(); void b15(); [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int motif); }
[ComImport, Guid("14314595-B4BC-4055-95F2-58F2E42C9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IElts { int Length { get; } IElt GetElement(int i); }

[ComImport, Guid("FB377FBE-8EA6-46D5-9C73-6499642D3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IInvoke { void Invoke(); }

static class Ecran {
  delegate bool Enum(IntPtr h, IntPtr l);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid g, [MarshalAs(UnmanagedType.Interface)] out object o);
  [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible a, int debut, int n, [Out] object[] r, out int lus);
  [DllImport("user32.dll")] static extern bool EnumWindows(Enum f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Enum f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr h, int i);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetMenuItemID(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  static string Classe(IntPtr h) { var s = new StringBuilder(200); GetClassNameW(h, s, 200); return s.ToString(); }
  static string Titre(IntPtr h) { var s = new StringBuilder(400); GetWindowTextW(h, s, 400); return s.ToString(); }

  const string RECUPERER = "Récupérer mes fichiers", GERER = "Gérer le service", FENETRE = "Sage Business Docs", ONGLET = "Services connectés Sage";
  // la confirmation de l'avertissement porte le même nom que le bouton
  static readonly string[] PERMIS = { RECUPERER, GERER, "Oui", "#actionDownload", "#docCheckBox" };

  class E { public IntPtr H; public IElt X; public string Nom, Id, Css; public int Type; }
  const int BOUTON = 50000, TEXTE = 50020;
  static IUia uia; static object tout;
  // Sage glisse des espaces insécables et des caractères d'icône dans ses libellés.
  static string Net(object o) { var s = new StringBuilder(); foreach (char c in o as string ?? "") { var k = char.GetUnicodeCategory(c); if (k == System.Globalization.UnicodeCategory.PrivateUse || k == System.Globalization.UnicodeCategory.Format || k == System.Globalization.UnicodeCategory.Control) continue; s.Append(char.IsWhiteSpace(c) ? ' ' : c == '’' ? '\'' : c); }
    return System.Text.RegularExpressions.Regex.Replace(s.ToString(), " +", " ").Trim(); }
  static List<E> Lire(IntPtr h) {
    if (uia == null) { uia = (IUia)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("FF48DBA4-60EF-4201-AA87-54103EEF594E"))); tout = uia.CreateTrueCondition(); }
    var r = new List<E>(); var l = uia.ElementFromHandle(h).FindAll(4, tout); // 4 = tous les descendants, dans l'ordre de la page
    for (int i = 0; i < l.Length; i++) try { var x = l.GetElement(i);
      r.Add(new E { H = h, X = x, Nom = Net(x.GetCurrentPropertyValue(30005)), Id = x.GetCurrentPropertyValue(30011) as string ?? "", Css = x.GetCurrentPropertyValue(30012) as string ?? "", Type = Convert.ToInt32(x.GetCurrentPropertyValue(30003)) });
    } catch (Exception x) { if (!(x is COMException || x is InvalidOperationException)) throw; } // la page a bougé pendant la lecture
    return r;
  }
  static void Appuyer(E e, string quoi) {
    Vivant(e.H); if (Array.IndexOf(PERMIS, quoi) < 0) throw new Exception("bouton non permis : " + quoi);
    // Relu à l'instant d'appuyer : l'élément doit toujours être celui qu'on a choisi.
    string nom = Net(e.X.GetCurrentPropertyValue(30005)), id = e.X.GetCurrentPropertyValue(30011) as string ?? "", css = e.X.GetCurrentPropertyValue(30012) as string ?? "";
    if (id == "buttonDelete" || nom.IndexOf("upprimer", StringComparison.Ordinal) >= 0) throw new Exception("bouton de suppression : jamais");
    bool bon = quoi == "#actionDownload" ? id == "actionDownload" : quoi == "#docCheckBox" ? css.Split(' ').Contains("docCheckBox") : nom == quoi;
    if (!bon) throw new Exception("l'écran a changé, rien n'est appuyé (" + quoi + ")");
    var vrai = e.X.GetCurrentPattern(10000) as IInvoke;
    if (vrai != null) { vrai.Invoke(); return; }
    // Pas un vrai bouton (un texte, une icône) : le même élément, vu par l'accès des lecteurs d'écran, qui sait cliquer.
    var c = (double[])e.X.GetCurrentPropertyValue(30001); var l = new List<IAccessible>();
    EnumChildWindows(e.H, (h, x) => { if (Classe(h) == "Chrome_WidgetWin_1" && IsWindowVisible(h)) { var g = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71"); object o; if (AccessibleObjectFromWindow(h, 0xFFFFFFFC, ref g, out o) >= 0 && o is IAccessible) Chercher((IAccessible)o, nom, c, 0, l); } return true; }, IntPtr.Zero);
    if (l.Count == 0) throw new Exception("élément non cliquable (" + quoi + ")");
    l[0].accDoDefaultAction(0);
  }
  static bool Repond(IntPtr h) { IntPtr r; return SendMessageTimeoutW(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 4000, out r) != IntPtr.Zero; }
  static void Vivant(IntPtr main) { if (!Repond(main)) throw new TimeoutException("Sage ne répond plus : tout s'arrête là"); }
  /// Une SEULE demande de fermeture : la répéter pendant que Sage ferme l'a figé le 24/12/2026.
  static bool Fermer(IntPtr main, Func<IntPtr> trouver) {
    var h = trouver(); if (h == IntPtr.Zero) return true;
    if (!Repond(main)) return false;
    PostMessageW(h, 0x112, (IntPtr)0xF060, IntPtr.Zero); // la croix de la fenêtre
    for (int i = 0; i < 40; i++) { Thread.Sleep(500); if (trouver() == IntPtr.Zero) return true; }
    return false;
  }
  static void Chercher(IAccessible a, string nom, double[] c, int prof, List<IAccessible> trouves) {
    try { int x, y, w, h; a.accLocation(out x, out y, out w, out h, 0);
      if (Math.Abs(x - c[0]) <= 1 && Math.Abs(y - c[1]) <= 1 && Math.Abs(w - c[2]) <= 1 && Math.Abs(h - c[3]) <= 1 && Net(a.get_accName(0)) == nom && !string.IsNullOrEmpty(a.get_accDefaultAction(0))) trouves.Add(a);
    } catch (Exception) { }
    int n = 0; try { n = a.accChildCount; } catch (Exception) { } if (n <= 0 || prof > 60) return;
    var r = new object[n]; int lus; if (AccessibleChildren(a, 0, n, r, out lus) < 0) return;
    for (int i = 0; i < lus; i++) { var e = r[i] as IAccessible; if (e != null) Chercher(e, nom, c, prof + 1, trouves); }
  }
  static T Attendre<T>(int secondes, string quoi, Func<T> f) where T : class {
    var fin = DateTime.Now.AddSeconds(secondes);
    while (true) { T r = null; try { r = f(); } catch (Exception x) { if (!(x is COMException || x is InvalidOperationException)) throw; } if (r != null) return r; if (DateTime.Now > fin) throw new Exception("pas vu à l'écran : " + quoi); Thread.Sleep(700); }
  }
  static E Un(IEnumerable<E> l) { var t = l.Take(2).ToList(); return t.Count == 1 ? t[0] : null; }

  static IntPtr Sage(int pid, Func<IntPtr, bool> f) { var r = IntPtr.Zero; EnumWindows((h, l) => { int p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h) && f(h)) { r = h; return false; } return true; }, IntPtr.Zero); return r; }
  static IntPtr Principale(int pid) { return Sage(pid, h => Classe(h) == "CamMainFrame"); }
  /// La fenêtre principale de Sage, pour savoir sur quel écran elle est. Zéro si elle n'est pas là.
  public static IntPtr Fenetre(int pid) { return Principale(pid); }
  static IntPtr Business(int pid) { return Sage(pid, h => Titre(h) == FENETRE && Classe(h) == "CamDialog"); }
  static List<IntPtr> Onglets(IntPtr main) { var r = new List<IntPtr>(); EnumChildWindows(main, (h, l) => { if (Classe(h) == "CamDialog" && IsWindowVisible(h) && Titre(h) != "") r.Add(h); return true; }, IntPtr.Zero); return r; }
  static IntPtr Services(IntPtr main) { return Onglets(main).FirstOrDefault(h => Titre(h) == ONGLET); }

  // Dossier > Services Connectés : Sage dessine ses menus lui-même, sans texte lisible. L'entrée se reconnaît à sa place :
  // le premier sous-menu de « Dossier » a trois lignes (Paramètres), elle le suit, un séparateur vient après.
  static IntPtr EntreeServices(IntPtr main) {
    var d = GetSubMenu(GetMenu(main), 1);
    for (int i = 0; i < GetMenuItemCount(d); i++) { var s = GetSubMenu(d, i); if (s == IntPtr.Zero) continue;
      uint id = GetMenuItemID(d, i + 1);
      if (GetMenuItemCount(s) == 3 && id != 0 && id != uint.MaxValue && GetMenuItemID(d, i + 2) == 0) return (IntPtr)id;
      break; }
    throw new Exception("le menu Dossier de Sage n'est pas celui attendu");
  }

  /// Le dossier affiché si Sage est à l'accueil, libre et en mode normal ; sinon null. Une saisie ouverte = null : on ne dérange pas.
  public static string DossierLibre(int pid) {
    var main = Principale(pid); if (main == IntPtr.Zero || !IsWindowEnabled(main)) return null;
    var t = Titre(main); int i = t.IndexOf("] : ", StringComparison.Ordinal); if (i < 0) return null;
    return Onglets(main).All(h => Titre(h) == "Mon Intuiciel") ? t.Substring(i + 4) : null;
  }

  /// Le dossier Téléchargements de Windows, là où Sage enregistre sans demander.
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)] static extern string SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid g, uint f, IntPtr jeton);
  public static string Telechargements() { return SHGetKnownFolderPath(new Guid("374DE290-123F-4565-9164-39C4925E467B"), 0, IntPtr.Zero); }

  /// Rend le chemin de l'archive (zip) du dossier affiché. « refaire » : en demande une nouvelle à Sage (elle remplace la précédente).
  public static string Archive(int pid, string dossier, bool refaire, string telechargements, Action<string> note) {
    var main = Principale(pid);
    if (main == IntPtr.Zero || !Titre(main).EndsWith(" : " + dossier)) throw new Exception("« " + dossier + " » n'est pas le dossier affiché, ou il est en lecture seule");
    if (!IsWindowEnabled(main)) throw new Exception("une fenêtre de Sage attend une réponse");
    bool etaitOuvert = Services(main) != IntPtr.Zero;
    try {
      if (etaitOuvert) throw new Exception("« Services connectés » est déjà ouvert par quelqu'un");
      PostMessageW(main, 0x111, EntreeServices(main), IntPtr.Zero);
      var carte = Attendre(30, "la carte Sage Business Docs", () => { var s = Services(main); if (s == IntPtr.Zero) return null; var l = Lire(s);
        int i = l.FindIndex(e => e.Type == TEXTE && e.Nom == FENETRE); if (i < 0) return null; var b = l.Skip(i).FirstOrDefault(e => e.Type == BOUTON); return b != null && b.Nom == GERER ? b : null; });
      Appuyer(carte, GERER);
      // La page s'affiche avant de savoir répondre : on laisse passer deux secondes, et on rappuie si rien ne s'ouvre.
      Func<E> fiche = () => { var l = Lire(Services(main)); return l.Any(e => e.Nom == "STOCKAGE ET PARTAGE") ? Un(l.Where(e => e.Nom == GERER)) : null; };
      for (int i = 0; i < 3 && Business(pid) == IntPtr.Zero; i++) {
        Attendre(30, "la fiche du service", fiche); Thread.Sleep(2000); Appuyer(Attendre(5, "la fiche du service", fiche), GERER);
        for (int j = 0; j < 12 && Business(pid) == IntPtr.Zero; j++) Thread.Sleep(700);
      }
      if (Business(pid) == IntPtr.Zero) throw new Exception("la fenêtre Business Docs ne s'ouvre pas");
      Thread.Sleep(4000); // Sage la recrée en l'ouvrant : on la retrouve à chaque lecture, sans garder son numéro
      Attendre(25, "les boutons de Business Docs", () => Lire(Business(pid)).FirstOrDefault(e => e.Type == BOUTON && e.Nom == RECUPERER));
      if (refaire) {
        // Le premier appui n'ouvre que l'avertissement : s'il est parti avant que la page soit prête, on le refait.
        // Deux questions connues, et elles seules ; tout autre texte arrête :
        //  - une archive a déjà été demandée aujourd'hui (Oui / Non) ;
        //  - la nouvelle archive remplacera la précédente (Annuler / Récupérer mes fichiers).
        // Ni l'une ni l'autre ne touche aux documents : seule l'archive est refaite.
        Func<List<E>, E> dejaAujourdhui = l => l.Any(e => e.Nom == "Nouvelle demande de récupération des fichiers") && l.Any(e => e.Nom.StartsWith("Souhaitez-vous vraiment demander de nouveau une récupération")) ? Un(l.Where(e => e.Type == BOUTON && e.Nom == "Oui")) : null;
        Func<bool> enCours = () => Lire(Business(pid)).Any(e => e.Nom.StartsWith("Etape 1/2"));
        Func<E> avertissement = () => { var l = Lire(Business(pid)); int i = l.FindIndex(e => e.Nom == "Vous ne pouvez avoir qu'une archive à la fois"); return i < 0 ? null : l.Skip(i).FirstOrDefault(e => e.Type == BOUTON && e.Nom == RECUPERER && e.Id != "buttonBuildArchive"); };
        E ok = null;
        for (int k = 0; k < 3 && ok == null; k++) {
          Thread.Sleep(2500); Appuyer(Attendre(10, RECUPERER, () => Un(Lire(Business(pid)).Where(e => e.Id == "buttonBuildArchive" && e.Nom == RECUPERER))), RECUPERER);
          var fin = DateTime.Now.AddSeconds(8); while (ok == null && DateTime.Now < fin) { Thread.Sleep(700); try { ok = avertissement() ?? dejaAujourdhui(Lire(Business(pid))); } catch (Exception x) { if (!(x is COMException || x is InvalidOperationException)) throw; } }
        }
        if (ok == null) { note("à l'écran : " + string.Join(" / ", Lire(Business(pid)).Where(e => e.Nom != "").Select(e => e.Nom).Distinct().Take(40))); throw new Exception("pas vu à l'écran : l'avertissement de récupération"); }
        bool deja = ok.Nom == "Oui"; Appuyer(ok, ok.Nom);
        // Après « Oui », Sage peut encore montrer l'autre avertissement, ou commencer aussitôt.
        for (int k = 0; deja && k < 12 && !enCours(); k++) { var w = avertissement(); if (w != null) { Appuyer(w, RECUPERER); break; } Thread.Sleep(500); }
        Attendre(20, "la préparation", () => enCours() ? "" : null);
      }
      // Le zip porte aussi l'index : on ne garde que lui, Sage n'enregistrant que le premier fichier.
      // Une vignette = sa case, puis son icône (« csv icon », « compressed icon ») ; la case porte « docCheckBoxSelect » quand elle est cochée.
      Func<List<E>, string, List<E>> cases = (l, icone) => { var r = new List<E>(); E c = null; foreach (var e in l) { if (e.Css.Split(' ').Contains("docCheckBox")) c = e; else if (e.Nom == icone && c != null) { r.Add(c); c = null; } } return r; };
      Func<E, bool> cochee = e => e.Css.Contains("docCheckBoxSelect");
      var page = Attendre(refaire ? 420 : 25, "l'archive prête", () => { var l = Lire(Business(pid)); return l.Any(e => e.Nom.StartsWith("Etape 2/2")) && cases(l, "compressed icon").Count > 0 ? l : null; });
      Thread.Sleep(1500); page = Lire(Business(pid));
      if (cases(page, "compressed icon").Count != 1) throw new Exception("plusieurs archives : cas pas encore prévu");
      var csv = cases(page, "csv icon"); if (csv.Count == 1 && cochee(csv[0])) Appuyer(csv[0], "#docCheckBox");
      Attendre(10, "l'archive seule cochée", () => { var l = Lire(Business(pid)); return cases(l, "csv icon").All(e => !cochee(e)) && cases(l, "compressed icon").All(cochee) ? "" : null; });
      var depart = DateTime.Now.AddSeconds(-2);
      Appuyer(Attendre(10, "le bouton de téléchargement", () => Un(Lire(Business(pid)).Where(e => e.Id == "actionDownload" && !e.Css.Contains("actionDisabled")))), "#actionDownload");
      // Le message de réussite de Sage ment parfois : seul compte le fichier, complet, sur le disque.
      long taille = -1;
      return Attendre(300, "l'archive dans " + telechargements, () => { var f = new DirectoryInfo(telechargements).GetFiles("Archives*.zip").Where(x => x.LastWriteTime >= depart).OrderByDescending(x => x.LastWriteTime).FirstOrDefault();
        if (f == null) return null; bool fini = f.Length > 0 && f.Length == taille; taille = f.Length; if (!fini) return null;
        try { using (f.Open(FileMode.Open, FileAccess.Read, FileShare.None)) return f.FullName; } catch (IOException) { return null; } });
    } finally {
      // Refermer ce qu'on a ouvert, et seulement cela : la fenêtre d'abord, puis l'onglet une fois Sage libre.
      if (!etaitOuvert && Repond(main)) {
        bool ok = Fermer(main, () => Business(pid));
        for (int i = 0; ok && i < 20 && !IsWindowEnabled(main); i++) Thread.Sleep(500);
        Thread.Sleep(1500);
        ok = ok && IsWindowEnabled(main) && Fermer(main, () => Services(main));
        if (!ok) note("la fenêtre Business Docs n'a pas pu être refermée");
      }
      if (!Repond(main)) note("Sage ne répond plus");
    }
  }
}
