// Always-on-top glass widget showing Claude and Codex limits. Reads them from the local dashboard server,
// which it starts by itself when needed. Built by build.ps1 with the C# 5 compiler included in Windows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

[assembly: AssemblyTitle("LLM Meter")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

class Limit { public string Label; public double Used; public double Minutes; public DateTime? ResetsAt; }
class Provider { public string Name; public string Error; public bool Missing; public double Updated; public List<Limit> Limits = new List<Limit>(); }

class Agent { public string Title, Step; public double Since; }
class Session
{
    public string Id, OriginalTitle; // the original title is only set when the session was renamed
    public string Provider, Status, Title, Folder, Window, Terminal, Model, Step;
    public double Since;
    public List<Agent> Agents = new List<Agent>();
}
class Command { public string Text, Terminal; public double Since; }
class Live
{
    public List<Session> Sessions = new List<Session>();
    public List<Command> Commands = new List<Command>();
    public int Idle;
    public bool Scanned, Exposed; // others may be able to open the key, see lib/access.mjs
    public string Show;
    public int Count(string status) { return Sessions.Count(x => x.Status == status); }
}

class Widget : Window
{
    static readonly string Root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    static readonly string Port = ValidPort(Environment.GetEnvironmentVariable("PORT"));
    static readonly string Url = "http://127.0.0.1:" + Port;
    static readonly string DataDir = FindData();
    static readonly string SettingsFile = Path.Combine(DataDir, "widget.json");
    static readonly string NamesFile = Path.Combine(DataDir, "names.json");
    static readonly string StartupLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "LLM Meter.lnk");

    readonly HttpClient http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(40), MaxResponseContentBufferSize = 8 << 20,
    };
    readonly StackPanel content = new StackPanel();
    readonly Border panel = new Border { CornerRadius = new CornerRadius(4), BorderBrush = White(0x30), BorderThickness = new Thickness(1) };
    List<Provider> providers;
    string problem = "checking limits…";
    Process server;
    DateTime serverStarted;
    const int Line = 0, Panel = 1, Sidebar = 2;
    int mode = Panel;
    bool opened; // the last click did something, so a second one must not change the view
    readonly HashSet<string> folded = new HashSet<string>(); // tools whose limits are hidden
    bool loading, liveLoading, liveFailed, sidebarOnLeft;
    Live live;
    string liveJson;
    static readonly string[] Levels = { "all", "names", "private" }; // from least to most strict
    string wanted; // a choice in the Show menu that the server has not saved yet
    int choices;
    readonly ScrollViewer scroller = new ScrollViewer();
    int tintLevel = 1;
    // The corner that stays put when the widget changes size. Only dragging moves it.
    double anchorX = double.NaN, anchorY = double.NaN;
    bool anchorRight, anchorBottom;
    IntPtr handle;

    [STAThread]
    static void Main()
    {
        bool first;
        using (new Mutex(true, "LlmMeter-" + Port, out first))
        {
            if (!first) return;
            new Application().Run(new Widget());
        }
    }

    Widget()
    {
        Title = "LLM Meter";
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        SizeToContent = SizeToContent.WidthAndHeight;
        WindowStartupLocation = WindowStartupLocation.Manual;
        AllowsTransparency = true;
        ShowInTaskbar = false;
        ShowActivated = false;
        Topmost = true;
        Background = Brushes.Transparent;
        Foreground = Brushes.White;
        FontFamily = new FontFamily("HelveticaNeue, Helvetica Neue, Helvetica, Arial");
        FontSize = 11.5;
        TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
        UseLayoutRounding = false; // rounding would make the bar gaps uneven
        LoadSettings();
        Content = Glass();
        ContextMenu = Menu();
        Draw();

        SourceInitialized += delegate { HideFromAltTab(); };
        Loaded += delegate { Place(); var ignored = Start(); };
        SizeChanged += OnSizeChanged;
        DpiChanged += delegate { Dispatcher.BeginInvoke(new Action(KeepOnScreen)); };
        Microsoft.Win32.SystemEvents.DisplaySettingsChanged += OnDisplayChanged;
        MouseLeftButtonDown += OnPress;
        Closed += delegate { Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= OnDisplayChanged; StopServer(); };

        Every(60, delegate { var ignored = Refresh(false); });
        Every(4, delegate { var ignored = RefreshLive(); });
        Every(20, Draw); // keeps the countdowns moving
        Every(2, StayOnTop);
        Every(0.18, Animate);
    }

    // The same rules as in server.mjs and lib/data.mjs.
    static string ValidPort(string text)
    {
        int port;
        return int.TryParse(text, out port) && port > 0 && port < 65536 ? port.ToString() : "4517";
    }

    // A folder in this Windows user's own profile. Files from an earlier version are copied there once.
    static string FindData()
    {
        string chosen = Environment.GetEnvironmentVariable("LLM_METER_DATA");
        if (!string.IsNullOrEmpty(chosen)) return Path.GetFullPath(chosen);
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LLM Meter"), old = Path.Combine(Root, "data");
        if (Directory.Exists(dir) || !Directory.Exists(old)) return dir;
        string fresh = dir + "." + Process.GetCurrentProcess().Id + ".tmp";
        try
        {
            Directory.CreateDirectory(fresh);
            foreach (var file in Directory.GetFiles(old)) File.Copy(file, Path.Combine(fresh, Path.GetFileName(file)));
            Directory.Move(fresh, dir);
            // Says that this history came from there, so that the dashboard can offer to delete the old copy.
            try { File.WriteAllText(Path.Combine(dir, "moved.json"), new JavaScriptSerializer().Serialize(new { from = old })); } catch (Exception) { }
        }
        catch (Exception)
        {
            try { Directory.Delete(fresh, true); } catch (Exception) { }
            if (!Directory.Exists(dir)) return old; // keep working, and try again at the next start
        }
        return dir;
    }

    static void Every(double seconds, Action action)
    {
        var t = new DispatcherTimer { Interval = TimeSpan.FromSeconds(seconds) };
        t.Tick += delegate { action(); };
        t.Start();
    }

    // ---- Glass ----

    // Plain transparency on purpose: Windows' own blur turns into solid grey on some computers.
    UIElement Glass()
    {
        var grid = new Grid();
        grid.Children.Add(panel);
        // A thin bar instead of the wide Windows one.
        scroller.Resources = (ResourceDictionary)System.Windows.Markup.XamlReader.Parse(@"<ResourceDictionary xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'>
          <Style TargetType='ScrollBar'><Setter Property='Width' Value='6'/><Setter Property='MinWidth' Value='6'/><Setter Property='Template'><Setter.Value><ControlTemplate TargetType='ScrollBar'>
            <Track x:Name='PART_Track' IsDirectionReversed='True'><Track.Thumb><Thumb><Thumb.Template><ControlTemplate TargetType='Thumb'><Border Background='#66FFFFFF' Margin='1,0,2,0'/></ControlTemplate></Thumb.Template></Thumb></Track.Thumb></Track>
          </ControlTemplate></Setter.Value></Setter></Style></ResourceDictionary>");
        scroller.Focusable = false;
        scroller.VerticalScrollBarVisibility = ScrollBarVisibility.Disabled;
        scroller.Content = content;
        grid.Children.Add(scroller);
        ApplyTint();
        return grid;
    }

    static readonly string[] Tints = { "Clear", "Tinted", "Dark" };

    void ApplyTint()
    {
        byte alpha = (mode == Sidebar ? new byte[] { 0xC8, 0xE4, 0xF6 } : new byte[] { 0x90, 0xCC, 0xF0 })[tintLevel];
        panel.Background = new SolidColorBrush(Color.FromArgb(alpha, 0x0C, 0x0C, 0x0C));
    }

    void HideFromAltTab()
    {
        handle = new WindowInteropHelper(this).Handle;
        SetWindowLong(handle, -20, GetWindowLong(handle, -20) | 0x80);
    }

    void StayOnTop()
    {
        // Raising the widget while its menu is open would cover the menu.
        if (handle != IntPtr.Zero && !ContextMenu.IsOpen) SetWindowPos(handle, new IntPtr(-1), 0, 0, 0, 0, 0x13);
    }

    // ---- Drawing ----

    static Brush White(byte alpha) { return new SolidColorBrush(Color.FromArgb(alpha, 255, 255, 255)); }
    static TextBlock Text(string s, double size, FontWeight weight, byte alpha)
    {
        return new TextBlock { Text = s, FontSize = size, FontWeight = weight, Foreground = White(alpha), VerticalAlignment = VerticalAlignment.Center };
    }
    static TextBlock Note(string s)
    {
        var t = Text(s, 11.5, FontWeights.Normal, 230);
        t.TextWrapping = TextWrapping.Wrap;
        t.Width = NoteWidth;
        t.HorizontalAlignment = HorizontalAlignment.Left;
        return t;
    }
    static bool IsOver(Limit l) { return l.ResetsAt.HasValue && l.ResetsAt.Value <= DateTime.UtcNow; }
    static string Percent(Limit l) { return IsOver(l) ? "reset" : Math.Round(l.Used) + "%"; }
    static readonly Brush Green = new SolidColorBrush(Color.FromRgb(0x5F, 0xD6, 0x7A));
    static readonly Brush Yellow = new SolidColorBrush(Color.FromRgb(0xFF, 0xCB, 0x4D));
    static readonly Brush Red = new SolidColorBrush(Color.FromRgb(0xFF, 0x6B, 0x6B));
    static readonly Brush Blue = new SolidColorBrush(Color.FromRgb(0x6C, 0xB2, 0xFF));

    static Brush LevelColor(Limit l, byte alpha)
    {
        if (IsOver(l)) return White(alpha);
        return l.Used >= 90 ? Red : l.Used >= 75 ? Yellow : Green;
    }
    static string ShortLabel(Limit l) { return l.Label.Replace("5-hour", "5h").Replace("Weekly", "wk").ToLowerInvariant(); }
    static TextBlock Cell(string s, double width, byte alpha, TextAlignment align)
    {
        var t = Text(s, 11.5, FontWeights.Normal, alpha);
        t.Width = width; t.TextAlignment = align; t.TextTrimming = TextTrimming.CharacterEllipsis;
        return t;
    }
    static string Until(Limit l)
    {
        if (!l.ResetsAt.HasValue) return "–";
        if (IsOver(l)) return "";
        var t = l.ResetsAt.Value - DateTime.UtcNow;
        if (t.TotalDays >= 1) return (int)t.TotalDays + "d " + t.Hours + "h";
        return t.TotalHours >= 1 ? (int)t.TotalHours + "h " + t.Minutes + "m" : Math.Max(1, t.Minutes) + "m";
    }

    void Draw()
    {
        content.Children.Clear();
        spinners.Clear();
        content.Margin = mode == Line ? new Thickness(11, 7, 11, 7) : new Thickness(14, 11, 14, 12);
        content.Orientation = mode == Line ? Orientation.Horizontal : Orientation.Vertical;
        ToolTip = null;
        if (providers == null) { content.Children.Add(Note(problem)); return; }
        for (int i = 0; i < providers.Count; i++) DrawProvider(providers[i], i > 0);
        if (mode == Line) DrawRunningLine(); else if (mode == Panel) DrawRunningPanel(); else DrawSidebar();
        var notes = providers.Where(p => p.Error != null).Select(p => p.Error).ToList();
        if (live != null && live.Exposed)
        {
            const string warning = "other accounts may be able to read this, see the dashboard";
            if (mode == Line) notes.Add(warning);
            else { var note = Note(warning); note.Foreground = Yellow; note.Margin = new Thickness(0, 10, 0, 0); content.Children.Add(note); }
        }
        if (problem != null) notes.Add(problem);
        if (notes.Count > 0) ToolTip = string.Join("\n", notes);
    }

    const double NoteWidth = 230;

    void DrawProvider(Provider p, bool gap)
    {
        bool stale = (p.Error != null || problem != null) && p.Limits.Count > 0;
        var name = Text(p.Name.ToLowerInvariant() + (stale ? " (old)" : ""), 11.5, FontWeights.Bold, 255);
        bool hide = folded.Contains(p.Name);
        var header = new StackPanel
        {
            Orientation = Orientation.Horizontal, Tag = p, Background = Brushes.Transparent, Cursor = Cursors.Hand, HorizontalAlignment = HorizontalAlignment.Left,
            ToolTip = (hide ? "Click to show the limits" : "Click to hide the limits") + (p.Updated > 0 ? "\nUpdated " + Ago(p.Updated) + " ago" : ""), // see OnPress
        };
        header.Children.Add(name);
        header.Children.Add(Arrow(hide));
        if (hide && p.Limits.Count > 0) header.Children.Add(Text(NextReset(p), 11.5, FontWeights.Normal, 195));
        if (mode == Line)
        {
            header.Margin = new Thickness(gap ? 18 : 0, 0, 0, 0);
            content.Children.Add(header);
            if (hide) return;
            foreach (var l in p.Limits)
            {
                var label = Text(ShortLabel(l), 11.5, FontWeights.Normal, 195);
                label.Margin = new Thickness(10, 0, 5, 0);
                content.Children.Add(label);
                content.Children.Add(Bar(l, 10, 3, 9));
                var used = Text(Percent(l), 11.5, FontWeights.Normal, 255);
                used.Foreground = LevelColor(l, 255);
                used.Margin = new Thickness(5, 0, 0, 0);
                content.Children.Add(used);
            }
            return;
        }
        header.Margin = new Thickness(0, gap ? 10 : 0, 0, 1);
        content.Children.Add(header);
        if (hide) return;
        if (p.Limits.Count == 0) content.Children.Add(Note(p.Error ?? "no limits reported"));
        foreach (var l in p.Limits)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 4, 0, 0) };
            // Model-specific limits have longer names; the tooltip shows them in full.
            var label = Cell(ShortLabel(l), 24, 195, TextAlignment.Left);
            label.ToolTip = l.Label;
            row.Children.Add(label);
            row.Children.Add(Bar(l, 20, 5, 11));
            var used = Cell(Percent(l), 42, 255, TextAlignment.Right);
            used.Foreground = LevelColor(l, 255);
            row.Children.Add(used);
            row.Children.Add(Cell(Until(l), 54, 195, TextAlignment.Right));
            content.Children.Add(row);
        }
    }

    // Points down while the limits are shown, and right while they are hidden.
    static UIElement Arrow(bool right)
    {
        return new System.Windows.Shapes.Polygon
        {
            Points = right ? new PointCollection { new Point(1, 0), new Point(6, 3.5), new Point(1, 7) } : new PointCollection { new Point(0, 1), new Point(7, 1), new Point(3.5, 6) },
            Width = 7, Height = 7, Fill = White(195), Margin = new Thickness(7, 1, 7, 0), VerticalAlignment = VerticalAlignment.Center,
        };
    }

    // The limit that keeps a tool from working, or else the shortest one.
    static string NextReset(Provider p)
    {
        var l = p.Limits.Where(x => x.Used >= 100 && !IsOver(x)).OrderByDescending(x => x.ResetsAt).FirstOrDefault() ?? p.Limits.OrderBy(x => x.Minutes).First();
        if (IsOver(l)) return ShortLabel(l) + " has reset";
        if (!l.ResetsAt.HasValue) return ShortLabel(l) + " " + Percent(l);
        return ShortLabel(l) + " resets in " + Until(l);
    }

    // ---- What is running ----

    static Brush StatusColor(string status)
    {
        return status == "waiting" ? Red : status == "done" ? Green : status == "working" ? Blue : Yellow;
    }

    static string StatusName(string status)
    {
        return status == "waiting" ? "needs you" : status == "background" ? "idle, command still on" : status;
    }

    // The shape differs too, so the status does not depend on color alone.
    static UIElement Mark(string status)
    {
        var color = StatusColor(status);
        if (status == "working") return Spinner();
        var box = new Grid { Width = 8, Height = 8, Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
        box.Children.Add(new Border { BorderBrush = color, BorderThickness = new Thickness(1) });
        if (status != "idle") box.Children.Add(new Border { Background = color, Width = status == "background" ? 4 : 8, HorizontalAlignment = HorizontalAlignment.Left });
        return box;
    }

    // Four blocks with a gap that travels around. All marks share one step count, so redrawing never makes them jump.
    static readonly List<Border[]> spinners = new List<Border[]>();
    static int step;

    static UIElement Spinner()
    {
        var box = new Canvas { Width = 8, Height = 8, Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
        var cells = new Border[4];
        for (int i = 0; i < 4; i++)
        {
            cells[i] = new Border { Width = 3.5, Height = 3.5, Background = Blue };
            Canvas.SetLeft(cells[i], i == 1 || i == 2 ? 4.5 : 0); // clockwise from the top left
            Canvas.SetTop(cells[i], i >= 2 ? 4.5 : 0);
            box.Children.Add(cells[i]);
        }
        spinners.Add(cells);
        Turn(cells);
        return box;
    }

    static void Turn(Border[] cells)
    {
        for (int i = 0; i < 4; i++) cells[i].Opacity = !SystemParameters.ClientAreaAnimation ? 1 : new[] { 0.15, 1, 0.8, 0.45 }[(i - step % 4 + 4) % 4];
    }

    static void Animate()
    {
        if (spinners.Count == 0 || !SystemParameters.ClientAreaAnimation) return;
        step++;
        foreach (var cells in spinners) Turn(cells);
    }

    static string Ago(double unixMs)
    {
        var t = DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(unixMs);
        if (t.TotalMinutes < 1) return "<1m";
        if (t.TotalHours < 1) return (int)t.TotalMinutes + "m";
        return t.TotalDays < 1 ? (int)t.TotalHours + "h " + t.Minutes + "m" : (int)t.TotalDays + "d " + t.Hours + "h";
    }

    static string NeedYou(int count) { return count + (count == 1 ? " needs you" : " need you"); }

    string Summary()
    {
        var parts = new List<string>();
        int agents = live.Sessions.Sum(x => x.Agents.Count);
        if (live.Count("waiting") > 0) parts.Add(NeedYou(live.Count("waiting")));
        parts.Add(live.Count("working") + " working");
        if (agents > 0) parts.Add(agents + (agents == 1 ? " subagent" : " subagents"));
        if (live.Count("background") > 0) parts.Add(live.Count("background") + " background");
        if (live.Count("done") > 0) parts.Add(live.Count("done") + " done");
        if (live.Count("idle") > 0) parts.Add(live.Count("idle") + " idle");
        return string.Join(", ", parts);
    }

    static TextBlock Heading(string s, double top)
    {
        var t = Text(s, 11.5, FontWeights.Bold, 255);
        t.Margin = new Thickness(0, top, 0, 1);
        return t;
    }

    static TextBlock Paragraph(string s, byte alpha, int lines)
    {
        var t = Text(s, 11.5, FontWeights.Normal, alpha);
        t.TextWrapping = TextWrapping.Wrap;
        t.TextTrimming = TextTrimming.CharacterEllipsis;
        t.LineHeight = 15;
        t.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
        t.MaxHeight = 15 * lines;
        t.Margin = new Thickness(16, 2, 0, 0);
        t.HorizontalAlignment = HorizontalAlignment.Left;
        return t;
    }

    // A mark, a title that shrinks to fit, and something on the right.
    static UIElement TitleRow(string status, string title, UIElement right, byte alpha, double top, Session session = null)
    {
        var row = new DockPanel { Margin = new Thickness(0, top, 0, 0), Background = Brushes.Transparent };
        var mark = Mark(status);
        DockPanel.SetDock(mark, Dock.Left);
        DockPanel.SetDock(right, Dock.Right);
        row.Children.Add(mark);
        row.Children.Add(right);
        var name = Text(title, 11.5, FontWeights.Normal, alpha);
        name.TextTrimming = TextTrimming.CharacterEllipsis;
        name.ToolTip = title;
        row.Tag = session; // for renaming, and for opening its window, see OnPress
        if (session != null && session.Window != null)
        {
            row.Cursor = Cursors.Hand;
            row.MouseEnter += delegate { name.TextDecorations = TextDecorations.Underline; };
            row.MouseLeave += delegate { name.TextDecorations = null; };
            name.ToolTip = title + "\nClick to go to its VS Code window, right-click to rename";
        }
        row.Children.Add(name);
        return row;
    }

    static TextBlock Time(double since)
    {
        var t = Text(Ago(since), 11.5, FontWeights.Normal, 195);
        t.Margin = new Thickness(10, 0, 0, 0);
        return t;
    }

    void DrawRunningLine()
    {
        if (live == null) return;
        int waiting = live.Count("waiting"), working = live.Count("working"), background = live.Count("background"), done = live.Count("done"), idle = live.Count("idle");
        var first = Mark(waiting > 0 ? "waiting" : working > 0 ? "working" : done > 0 ? "done" : background > 0 ? "background" : "idle");
        ((FrameworkElement)first).Margin = new Thickness(18, 0, 6, 0);
        content.Children.Add(first);
        // Only agents that are busy count as working. A finished one can leave a command on, such as a dev server.
        var parts = new List<string>();
        if (waiting > 0) parts.Add(NeedYou(waiting));
        if (working > 0) parts.Add(working + " working");
        if (done > 0) parts.Add(done + " done");
        if (background > 0) parts.Add(background + " background");
        if (parts.Count == 0) parts.Add(idle > 0 ? idle + " idle" : "nothing open");
        var t = Text(string.Join(", ", parts), 11.5, FontWeights.Normal, 255);
        if (waiting > 0) t.Foreground = Red;
        content.Children.Add(t);
    }

    void DrawRunningPanel()
    {
        content.Children.Add(Heading("running" + (liveFailed ? " (old)" : ""), 12));
        if (live == null) { content.Children.Add(Note(liveFailed ? "not available" : "checking…")); return; }
        var active = live.Sessions.Where(x => x.Status != "idle").ToList();
        foreach (var x in active.Take(5))
        {
            var row = (FrameworkElement)TitleRow(x.Status, x.Title, Time(x.Since), 255, 4, x);
            row.Width = 250; // lines up with the limit rows
            row.HorizontalAlignment = HorizontalAlignment.Left;
            content.Children.Add(row);
        }
        var rest = new List<string>();
        if (active.Count > 5) rest.Add((active.Count - 5) + " more");
        if (live.Count("idle") > 0) rest.Add(live.Count("idle") + " idle");
        if (active.Count == 0 && rest.Count == 0) rest.Add("nothing open");
        if (rest.Count > 0)
        {
            var t = Text(string.Join(", ", rest), 11.5, FontWeights.Normal, 195);
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 4, 0, 0) };
            if (live.Count("idle") > 0) row.Children.Add(Mark("idle"));
            row.Children.Add(t);
            content.Children.Add(row);
        }
    }

    void DrawSidebar()
    {
        content.Children.Add(Heading("running" + (liveFailed ? " (old)" : ""), 18));
        if (live == null) { content.Children.Add(Note(liveFailed ? "not available" : "checking…")); return; }
        var summary = Paragraph(live.Sessions.Count == 0 ? "nothing open" : Summary(), 195, 3);
        summary.Margin = new Thickness(0, 2, 0, 0);
        content.Children.Add(summary);
        if (live.Show == "names" && live.Count("working") > 0)
        {
            var hint = Paragraph("To also see what they are doing: right-click, Show, Everything", 150, 2);
            hint.Margin = new Thickness(0, 2, 0, 0);
            content.Children.Add(hint);
        }
        foreach (var x in live.Sessions)
        {
            bool idle = x.Status == "idle";
            var block = new StackPanel { Tag = x, Background = Brushes.Transparent }; // right-click works anywhere on it
            content.Children.Add(new Border { Height = 1, Background = White(0x22), Margin = new Thickness(0, 10, 0, 0) });
            content.Children.Add(block);
            block.Children.Add(TitleRow(x.Status, x.Title, Text(x.Window == null ? "" : "  open", 11.5, FontWeights.Normal, 195), idle ? (byte)215 : (byte)255, 9, x));
            var state = Paragraph("", 195, 2);
            state.Inlines.Add(new System.Windows.Documents.Run(StatusName(x.Status)) { Foreground = StatusColor(x.Status) });
            state.Inlines.Add(new System.Windows.Documents.Run(" " + Ago(x.Since) + ", " + x.Provider + (x.Model == null ? "" : " " + x.Model.Replace("claude-", ""))));
            block.Children.Add(state);
            var folder = Paragraph(x.Folder, 195, 2);
            folder.ToolTip = x.Folder;
            block.Children.Add(folder);
            if (x.Terminal != null) block.Children.Add(Paragraph(x.Terminal, 195, 1));
            if (!idle && !string.IsNullOrEmpty(x.Step)) { var step = Paragraph("> " + x.Step, 255, 3); step.ToolTip = Tip(x.Step); block.Children.Add(step); }
            foreach (var a in x.Agents)
            {
                var row = (FrameworkElement)TitleRow("working", a.Title, Time(a.Since), 255, 5);
                row.Margin = new Thickness(16, 5, 0, 0);
                block.Children.Add(row);
                if (!string.IsNullOrEmpty(a.Step)) { var step = Paragraph("> " + a.Step, 195, 2); step.Margin = new Thickness(32, 2, 0, 0); block.Children.Add(step); }
            }
        }
        content.Children.Add(Heading("other terminals", 20));
        if (!live.Scanned) content.Children.Add(Text("checking…", 11.5, FontWeights.Normal, 195));
        else if (live.Commands.Count == 0) content.Children.Add(Text("no commands running", 11.5, FontWeights.Normal, 195));
        foreach (var c in live.Commands)
        {
            var row = (FrameworkElement)TitleRow("working", c.Text, Time(c.Since), 255, 6);
            content.Children.Add(row);
            if (c.Terminal != null) content.Children.Add(Paragraph(c.Terminal, 195, 1));
        }
        if (live.Idle > 0)
        {
            var t = Text(live.Idle + " more open, nothing running", 11.5, FontWeights.Normal, 195);
            t.Margin = new Thickness(0, 7, 0, 0);
            content.Children.Add(t);
        }
    }

    static TextBlock Tip(string s) { return new TextBlock { Text = s, TextWrapping = TextWrapping.Wrap, MaxWidth = 420 }; }

    // VS Code puts the folder name in its window titles, as in "app.js - shop - Visual Studio Code".
    static List<IntPtr> EditorWindows(string folder)
    {
        string name = Path.GetFileName(folder.TrimEnd('\\', '/'));
        var editors = new HashSet<uint>(Process.GetProcesses().Where(p => p.ProcessName == "Code" || p.ProcessName == "Cursor").Select(p => (uint)p.Id));
        var found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!editors.Contains(pid) || !IsWindowVisible(h)) return true;
            var title = new System.Text.StringBuilder(1024);
            GetWindowText(h, title, title.Capacity);
            var parts = title.ToString().Split(new[] { " - " }, StringSplitOptions.None);
            // The folder comes after the open file, so skip a file that happens to have the same name.
            int at = Array.FindLastIndex(parts, x => string.Equals(x, name, StringComparison.OrdinalIgnoreCase));
            if (at >= 0 && at >= parts.Length - 3) found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    void ShowEditor(string folder)
    {
        opened = true;
        var windows = EditorWindows(folder);
        if (windows.Count == 1)
        {
            if (IsIconic(windows[0])) ShowWindow(windows[0], 9); // restore
            if (SetForegroundWindow(windows[0])) return;
        }
        // No single match: let VS Code decide which window to use.
        var path = folder.Replace('\\', '/').Split('/').Select((p, i) => i == 0 ? p : Uri.EscapeDataString(p));
        Launch("vscode://file/" + string.Join("/", path));
    }

    static void Launch(string address)
    {
        try { Process.Start(address); }
        catch (Exception e) { MessageBox.Show("Could not open it.\n" + e.Message, "LLM Meter"); }
    }

    // Terminal-style blocks. The taller line marks how much of the time window has passed.
    static UIElement Bar(Limit l, int cells, double cellWidth, double height)
    {
        const double space = 1.6;
        double width = cells * (cellWidth + space) - space;
        var bar = new Canvas { Width = width, Height = height + 4, VerticalAlignment = VerticalAlignment.Center };
        int filled = IsOver(l) || l.Used <= 0 ? 0 : Math.Max(1, (int)Math.Round(Math.Min(100, l.Used) / 100 * cells));
        for (int i = 0; i < cells; i++)
        {
            var block = new Border { Width = cellWidth, Height = height, Background = i < filled ? LevelColor(l, 235) : White(0x30) };
            Canvas.SetLeft(block, i * (cellWidth + space));
            Canvas.SetTop(block, 2);
            bar.Children.Add(block);
        }
        if (l.ResetsAt.HasValue && !IsOver(l) && l.Minutes > 0)
        {
            double passed = 1 - (l.ResetsAt.Value - DateTime.UtcNow).TotalMinutes / l.Minutes;
            if (passed >= 0 && passed <= 1)
            {
                // Sits in the gap between two blocks, so it stays visible over filled ones.
                double x = Math.Round(passed * cells) * (cellWidth + space) - space;
                var now = new Border { Width = space, Height = height + 4, Background = Brushes.White };
                Canvas.SetLeft(now, Math.Max(-space, x));
                bar.Children.Add(now);
            }
        }
        return bar;
    }

    // ---- Data ----

    class WrongServer : Exception { }

    static string Hex(byte[] bytes) { return string.Concat(bytes.Select(x => x.ToString("x2"))); }

    static string Sign(byte[] key, string text)
    {
        using (var h = new HMACSHA256(key)) return Hex(h.ComputeHash(System.Text.Encoding.UTF8.GetBytes(text)));
    }

    static string RandomText()
    {
        var bytes = new byte[16];
        using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
        return Hex(bytes);
    }

    // The server makes it when it starts, before its first answer, so only read it after that. Never sent. See lib/access.mjs.
    static byte[] ReadKey()
    {
        try
        {
            string text = File.ReadAllText(Path.Combine(DataDir, "access.key")).Trim();
            if (text.Length == 64) return Enumerable.Range(0, 32).Select(i => Convert.ToByte(text.Substring(i * 2, 2), 16)).ToArray();
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (FormatException) { }
        throw new WrongServer();
    }

    static string Pass(byte[] key, string kind)
    {
        var until = DateTime.UtcNow.AddSeconds(55) - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        string body = kind + "." + (long)until.TotalMilliseconds + "." + RandomText();
        return body + "." + Sign(key, body);
    }

    async Task<string> Ask(string path, string body = null)
    {
        if (!await ServerAnswers()) throw new HttpRequestException();
        await Send(null, "/api/settings", null); // first without a pass, so another program on the port never gets one
        return await Send(ReadKey(), path, body);
    }

    // Only believes an answer from a server that knows the key too. A pass lasts under a minute. Without a key, none is sent.
    async Task<string> Send(byte[] key, string path, string body)
    {
        string nonce = RandomText();
        using (var message = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, Url + path))
        {
            if (key != null) message.Headers.Add("Authorization", "Bearer " + Pass(key, "use"));
            message.Headers.Add("X-Llm-Meter-Nonce", nonce);
            if (body != null) message.Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");
            using (var res = await http.SendAsync(message))
            {
                IEnumerable<string> proof;
                if (!res.Headers.TryGetValues("X-Llm-Meter-Proof", out proof) || proof.First() != Sign(key ?? ReadKey(), "server." + nonce)) throw new WrongServer();
                if (key == null) return null;
                res.EnsureSuccessStatusCode();
                return await res.Content.ReadAsStringAsync();
            }
        }
    }

    async Task OpenDashboard()
    {
        try
        {
            await Ask("/api/settings"); // so that the pass below does not go to another program
            Launch(Url + "/#" + Pass(ReadKey(), "open"));
        }
        catch (Exception) { MessageBox.Show(problem ?? "The dashboard server does not answer. Try again in a minute.", Title); }
    }

    // A stricter choice empties the list at once. If it cannot be saved, the list stays empty and RefreshLive tries again.
    async Task SetShow(string value)
    {
        wanted = value;
        choices++;
        if (live == null || Array.IndexOf(Levels, value) > Array.IndexOf(Levels, live.Show)) { live = null; liveJson = null; Draw(); }
        if (!await SaveShow()) MessageBox.Show("Could not save the setting, because the dashboard server does not answer. The widget keeps trying.", Title);
        await RefreshLive();
    }

    async Task<bool> SaveShow()
    {
        string value = wanted;
        if (value == null) return true;
        try { await Ask("/api/settings", "{\"show\":\"" + value + "\"}"); }
        catch (Exception) { return false; }
        if (wanted == value) wanted = null;
        return true;
    }

    async Task Refresh(bool force)
    {
        if (loading) return;
        loading = true;
        try
        {
            if (!await ServerAnswers()) StartServer();
            for (int i = 0; i < 20 && !await ServerAnswers(); i++) await Task.Delay(250);
            providers = Parse(await Ask("/api/quota" + (force ? "?force" : "")));
            problem = null;
        }
        catch (System.ComponentModel.Win32Exception) { problem = "Node.js was not found. Install it, then restart the widget."; }
        catch (WrongServer) { problem = "Port " + Port + " is used by another program, or by another version of LLM Meter. Close it, or set PORT to another number."; }
        catch (Exception) { problem = "Can't reach the dashboard server. Trying again every minute."; }
        finally { loading = false; }
        Draw();
    }

    async Task Start() { await Refresh(false); await RefreshLive(); }

    async Task RefreshLive()
    {
        if (liveLoading || loading) return;
        liveLoading = true;
        bool failed = liveFailed;
        string json = null;
        int before;
        do
        {
            before = choices;
            try
            {
                if (!await SaveShow()) throw new HttpRequestException();
                json = await Ask("/api/live?brief" + (mode == Sidebar ? "" : "&scan=0"));
                liveFailed = false;
            }
            catch (Exception) { json = null; liveFailed = true; }
        }
        while (before != choices); // this answer is from before the last choice
        liveLoading = false;
        if (json == liveJson && failed == liveFailed) return;
        if (json != null)
        {
            try { live = ParseLive(json); liveJson = json; }
            catch (Exception) { liveFailed = true; } // an older server without this feature
        }
        Draw();
    }

    static string Str(Dictionary<string, object> d, string key) { object v; return d.TryGetValue(key, out v) ? v as string : null; }
    static IEnumerable<Dictionary<string, object>> Items(Dictionary<string, object> d, string key)
    {
        return ((System.Collections.IEnumerable)d[key]).Cast<Dictionary<string, object>>();
    }

    static Live ParseLive(string json)
    {
        var all = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(json);
        var result = new Live { Scanned = (bool)all["scanned"], Show = Str(all, "show"), Exposed = all.ContainsKey("exposed") };
        foreach (var x in Items(all, "sessions"))
        {
            var last = Items(x, "events").LastOrDefault();
            var waiting = Str(x, "waitingFor");
            var s = new Session
            {
                Id = Str(x, "id"), OriginalTitle = x.ContainsKey("originalTitle") ? Str(x, "originalTitle") ?? "new session" : null,
                Provider = Str(x, "provider"), Status = Str(x, "status"), Title = Str(x, "title") ?? "new session", Folder = Str(x, "cwd") ?? "",
                Window = Str(x, "window"), Terminal = Str(x, "terminal"), Model = Str(x, "model"), Since = Convert.ToDouble(x["since"]),
                Step = waiting != null ? "waiting for: " + waiting : last == null ? null : Str(last, "text"),
            };
            foreach (var a in Items(x, "agents"))
            {
                var step = a["activity"] as Dictionary<string, object>;
                s.Agents.Add(new Agent { Title = Str(a, "title"), Since = Convert.ToDouble(a["startedAt"]), Step = step == null ? null : Str(step, "text") });
            }
            result.Sessions.Add(s);
        }
        var terminals = (Dictionary<string, object>)all["terminals"];
        result.Idle = Convert.ToInt32(terminals["idle"]);
        foreach (var c in Items(terminals, "commands"))
            result.Commands.Add(new Command { Text = Str(c, "command"), Terminal = Str(c, "terminal"), Since = Convert.ToDouble(c["startedAt"]) });
        return result;
    }

    static List<Provider> Parse(string json)
    {
        var all = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
        var list = new List<Provider>();
        foreach (var name in new[] { "Claude", "Codex" })
        {
            var q = (Dictionary<string, object>)all[name.ToLowerInvariant()];
            var p = new Provider { Name = name, Error = q["error"] as string, Missing = true.Equals(q["missing"]) };
            object updated;
            if (q.TryGetValue("updatedAt", out updated) && updated != null) p.Updated = Convert.ToDouble(updated);
            foreach (Dictionary<string, object> w in (System.Collections.IEnumerable)q["windows"])
                p.Limits.Add(new Limit
                {
                    Label = (string)w["label"], Used = Convert.ToDouble(w["used"]), Minutes = Convert.ToDouble(w["minutes"]),
                    ResetsAt = w["resetsAt"] == null ? (DateTime?)null : new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(Convert.ToDouble(w["resetsAt"])),
                });
            list.Add(p);
        }
        // Leave out a tool that is not installed, unless neither is.
        return list.All(p => p.Missing) ? list : list.Where(p => !p.Missing).ToList();
    }

    static async Task<bool> ServerAnswers()
    {
        try { using (var c = new TcpClient()) { await c.ConnectAsync("127.0.0.1", int.Parse(Port)); return true; } }
        catch (SocketException) { return false; }
    }

    void StartServer()
    {
        if (server != null && !server.HasExited && (DateTime.UtcNow - serverStarted).TotalSeconds < 30) return;
        StopServer();
        var info = new ProcessStartInfo(FindNode(), "server.mjs --with-parent")
        {
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
        };
        info.EnvironmentVariables["LLM_METER_DATA"] = DataDir;
        server = Process.Start(info);
        serverStarted = DateTime.UtcNow;
    }

    // Only looks in the folders of PATH. Windows itself would try the current folder first.
    static string FindNode()
    {
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(x => x.Trim().Trim('"')))
        {
            try { if (Path.IsPathRooted(dir) && File.Exists(Path.Combine(dir, "node.exe"))) return Path.Combine(dir, "node.exe"); }
            catch (ArgumentException) { } // not a valid path
        }
        throw new System.ComponentModel.Win32Exception(2);
    }

    // The server exits when its input closes, which also happens if the widget crashes.
    void StopServer()
    {
        if (server == null) return;
        try { server.StandardInput.Close(); } catch (Exception) { }
        server.Dispose();
        server = null;
    }

    // ---- Menu, position and settings ----

    ContextMenu Menu()
    {
        var menu = new ContextMenu();
        Func<string, Action, MenuItem> add = delegate(string text, Action act)
        {
            var item = new MenuItem { Header = text };
            item.Click += delegate { act(); };
            menu.Items.Add(item);
            return item;
        };
        Session target = null;
        var rename = add("Rename\u2026", delegate { Rename(target); });
        var original = add("Use original name", delegate { SaveName(target, ""); });
        var line = new Separator();
        menu.Items.Add(line);
        ContextMenuOpening += delegate(object sender, ContextMenuEventArgs e)
        {
            target = SessionAt(e.OriginalSource, false);
            if (live != null && live.Show == "private") target = null; // its real name is not known here
            rename.Visibility = line.Visibility = target != null ? Visibility.Visible : Visibility.Collapsed;
            original.Visibility = target != null && target.OriginalTitle != null ? Visibility.Visible : Visibility.Collapsed;
        };
        add("Open dashboard", delegate { var ignored = OpenDashboard(); });
        add("Refresh now", delegate { var ignored = Refresh(true); });
        var view = new MenuItem { Header = "View" };
        var views = new[] { "One line", "Panel", "Sidebar" };
        for (int i = 0; i < views.Length; i++)
        {
            int m = i;
            var item = new MenuItem { Header = views[i] };
            item.Click += delegate { SetMode(m); };
            view.Items.Add(item);
        }
        menu.Items.Add(view);
        var glass = new MenuItem { Header = "Glass" };
        for (int i = 0; i < Tints.Length; i++)
        {
            int level = i;
            var item = new MenuItem { Header = Tints[i] };
            item.Click += delegate { tintLevel = level; ApplyTint(); SaveSettings(); };
            glass.Items.Add(item);
        }
        menu.Items.Add(glass);
        var show = new MenuItem { Header = "Show" };
        foreach (var text in new[] { "Everything", "Session names only", "Private" })
        {
            string level = Levels[show.Items.Count];
            var item = new MenuItem { Header = text };
            item.Click += delegate { var ignored = SetShow(level); };
            show.Items.Add(item);
        }
        menu.Items.Add(show);
        var startup = add("Start with Windows", ToggleStartup);
        menu.Items.Add(new Separator());
        add("Close widget", Close);
        menu.Opened += delegate
        {
            startup.IsChecked = File.Exists(StartupLink);
            for (int i = 0; i < views.Length; i++) ((MenuItem)view.Items[i]).IsChecked = i == mode;
            for (int i = 0; i < Tints.Length; i++) ((MenuItem)glass.Items[i]).IsChecked = i == tintLevel;
            string now = wanted ?? (live == null ? null : live.Show);
            show.IsEnabled = now != null;
            for (int i = 0; i < Levels.Length; i++) ((MenuItem)show.Items[i]).IsChecked = now == Levels[i];
        };
        return menu;
    }

    void SetMode(int next)
    {
        if (next == mode) return;
        bool wasSidebar = mode == Sidebar;
        if (next == Sidebar)
        {
            var area = WorkArea();
            sidebarOnLeft = Left + ActualWidth / 2 < area.Left + area.Width / 2;
        }
        mode = next;
        Draw();
        ApplyTint();
        if (next == Sidebar) DockToSide();
        else if (wasSidebar)
        {
            scroller.ScrollToTop();
            scroller.VerticalScrollBarVisibility = ScrollBarVisibility.Disabled;
            Width = Height = double.NaN;
            SizeToContent = SizeToContent.WidthAndHeight;
            UpdateLayout();
            KeepOnScreen();
        }
        SaveSettings();
        var ignored = RefreshLive();
    }

    void DockToSide()
    {
        var area = WorkArea();
        SizeToContent = SizeToContent.Manual;
        scroller.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
        Width = Math.Min(340, area.Width);
        Height = area.Height;
        Left = sidebarOnLeft ? area.Left : area.Right - Width;
        Top = area.Top;
    }

    // The part of the current screen that the taskbar leaves free.
    Rect WorkArea()
    {
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        var source = PresentationSource.FromVisual(this);
        if (handle == IntPtr.Zero || source == null || !GetMonitorInfo(MonitorFromWindow(handle, 2), ref info)) return SystemParameters.WorkArea;
        var m = source.CompositionTarget.TransformFromDevice;
        return new Rect(m.Transform(new Point(info.WorkL, info.WorkT)), m.Transform(new Point(info.WorkR, info.WorkB)));
    }

    void ToggleStartup()
    {
        try
        {
            if (File.Exists(StartupLink)) { File.Delete(StartupLink); return; }
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link = shell.CreateShortcut(StartupLink);
            link.TargetPath = Assembly.GetExecutingAssembly().Location;
            link.WorkingDirectory = Root;
            link.Save();
        }
        catch (Exception e) { MessageBox.Show("Could not change the startup setting.\n" + e.Message, Title); }
    }

    // The session drawn at the clicked spot. Its details in the sidebar count too, unless only the title should.
    static Session SessionAt(object clicked, bool titleOnly) { return TagAt<Session>(clicked, titleOnly); }

    static T TagAt<T>(object clicked, bool titleOnly) where T : class
    {
        for (var el = clicked as DependencyObject; el != null; el = el is Visual ? VisualTreeHelper.GetParent(el) : LogicalTreeHelper.GetParent(el))
        {
            var panel = el as Panel;
            if (panel != null && panel.Tag is T && (!titleOnly || panel is DockPanel)) return (T)panel.Tag;
        }
        return null;
    }

    void Fold(string name)
    {
        opened = true;
        if (!folded.Remove(name)) folded.Add(name);
        Draw();
        SaveSettings();
    }

    // ---- Renaming ----

    void Rename(Session s)
    {
        string name = AskName(s.Title);
        if (name != null) SaveName(s, name);
    }

    // Returns null when canceled.
    string AskName(string current)
    {
        var box = new TextBox
        {
            Text = current, MaxLength = 80, FontSize = 13, Padding = new Thickness(6, 5, 6, 5), Foreground = Brushes.White, CaretBrush = Brushes.White,
            Background = White(0x14), BorderBrush = Blue, SelectionBrush = Blue,
        };
        var hint = Text("Enter to save, Esc to cancel. Empty brings back the original.", 11, FontWeights.Normal, 195);
        hint.Margin = new Thickness(0, 7, 0, 0);
        var body = new StackPanel { Width = 330, Margin = new Thickness(14, 10, 14, 12) };
        var title = Text("rename", 11.5, FontWeights.Bold, 255);
        title.Margin = new Thickness(0, 0, 0, 7);
        body.Children.Add(title);
        body.Children.Add(box);
        body.Children.Add(hint);
        var dialog = new Window
        {
            Owner = this, Title = "Rename session", WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, SizeToContent = SizeToContent.WidthAndHeight,
            AllowsTransparency = true, Background = Brushes.Transparent, ShowInTaskbar = false, Topmost = true, FontFamily = FontFamily, WindowStartupLocation = WindowStartupLocation.Manual,
            Content = new Border { CornerRadius = new CornerRadius(4), BorderBrush = White(0x50), BorderThickness = new Thickness(1), Background = new SolidColorBrush(Color.FromRgb(0x14, 0x14, 0x14)), Child = body },
        };
        TextOptions.SetTextFormattingMode(dialog, TextFormattingMode.Display);
        var area = WorkArea();
        dialog.Left = Left; dialog.Top = Top;
        dialog.Loaded += delegate
        {
            // Over the widget, but never past the edge of the screen.
            dialog.Left = Math.Max(area.Left, Math.Min(Left + 12, area.Right - dialog.ActualWidth));
            dialog.Top = Math.Max(area.Top, Math.Min(Top + 40, area.Bottom - dialog.ActualHeight));
            dialog.Activate();
            box.Focus();
            box.SelectAll();
        };
        dialog.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.Key == Key.Enter) { e.Handled = true; dialog.DialogResult = true; }
            else if (e.Key == Key.Escape) { e.Handled = true; dialog.DialogResult = false; }
        };
        return dialog.ShowDialog() == true ? box.Text.Trim() : null;
    }

    // The server reads this file, so the dashboard shows the same names.
    void SaveName(Session s, string name)
    {
        string original = s.OriginalTitle ?? s.Title;
        bool reset = name == "" || name == original;
        try
        {
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var names = (File.Exists(NamesFile) ? json.Deserialize<Dictionary<string, object>>(File.ReadAllText(NamesFile)) : null) ?? new Dictionary<string, object>();
            string key = s.Provider + ":" + s.Id;
            if (reset) names.Remove(key); else names[key] = name;
            Directory.CreateDirectory(DataDir);
            string fresh = NamesFile + ".tmp";
            File.WriteAllText(fresh, json.Serialize(names));
            if (File.Exists(NamesFile)) File.Replace(fresh, NamesFile, null); else File.Move(fresh, NamesFile);
        }
        catch (Exception e) { MessageBox.Show("Could not save the name.\n" + e.Message, Title); return; }
        // Show it now. The list may have been read again while the box was open, so look the session up.
        if (live != null) foreach (var x in live.Sessions.Where(x => x.Provider == s.Provider && x.Id == s.Id)) { x.Title = reset ? original : name; x.OriginalTitle = reset ? null : original; }
        liveJson = null;
        Draw();
    }

    void OnPress(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 2)
        {
            if (!opened) SetMode((mode + 1) % 3);
            return;
        }
        opened = false;
        if (e.ClickCount > 2 || Mouse.LeftButton != MouseButtonState.Pressed) return;
        double left = Left, top = Top;
        var session = SessionAt(e.OriginalSource, true);
        var tool = TagAt<Provider>(e.OriginalSource, false);
        string folder = session == null ? null : session.Window;
        DragMove(); // returns when the button is released
        if (left == Left && top == Top)
        {
            if (folder != null) ShowEditor(folder);
            else if (tool != null) Fold(tool.Name);
            return;
        }
        if (mode == Sidebar)
        {
            var area = WorkArea();
            sidebarOnLeft = Left + ActualWidth / 2 < area.Left + area.Width / 2;
            DockToSide();
        }
        else { SetAnchor(); KeepOnScreen(); SetAnchor(); }
        SaveSettings();
    }

    void Place()
    {
        if (double.IsNaN(anchorX))
        {
            var area = SystemParameters.WorkArea;
            anchorX = area.Right - 16; anchorY = area.Bottom - 16;
            anchorRight = anchorBottom = true;
        }
        KeepOnScreen();
    }

    // Uses the corner nearest to the edges of the screen, so a widget in a corner grows away from it.
    void SetAnchor()
    {
        var area = WorkArea();
        anchorRight = Left + ActualWidth / 2 > area.Left + area.Width / 2;
        anchorBottom = Top + ActualHeight / 2 > area.Top + area.Height / 2;
        anchorX = anchorRight ? Left + ActualWidth : Left;
        anchorY = anchorBottom ? Top + ActualHeight : Top;
    }

    void OnSizeChanged(object sender, SizeChangedEventArgs e) { if (IsLoaded && mode != Sidebar) KeepOnScreen(); }

    void OnDisplayChanged(object sender, EventArgs e) { Dispatcher.BeginInvoke(new Action(KeepOnScreen)); }

    void KeepOnScreen()
    {
        if (mode == Sidebar) { DockToSide(); return; }
        double x = SystemParameters.VirtualScreenLeft, y = SystemParameters.VirtualScreenTop;
        double left = anchorRight ? anchorX - ActualWidth : anchorX, top = anchorBottom ? anchorY - ActualHeight : anchorY;
        Left = Math.Max(x, Math.Min(left, x + SystemParameters.VirtualScreenWidth - ActualWidth));
        Top = Math.Max(y, Math.Min(top, y + SystemParameters.VirtualScreenHeight - ActualHeight));
    }

    void LoadSettings()
    {
        try
        {
            var s = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(SettingsFile));
            anchorX = Convert.ToDouble(s["left"]);
            anchorY = Convert.ToDouble(s["top"]);
            tintLevel = Math.Max(0, Math.Min(2, Convert.ToInt32(s["tint"])));
            if (s.ContainsKey("folded")) foreach (var name in (System.Collections.IEnumerable)s["folded"]) folded.Add((string)name);
            if (!s.ContainsKey("mode")) return; // saved by an earlier version
            anchorRight = (bool)s["right"];
            anchorBottom = (bool)s["bottom"];
            mode = Math.Max(Line, Math.Min(Sidebar, Convert.ToInt32(s["mode"])));
            sidebarOnLeft = (bool)s["sidebarOnLeft"];
        }
        catch (Exception) { /* first start, or an unreadable file: use the defaults */ }
    }

    void SaveSettings()
    {
        // Wait for layout, so a size change has settled before its position is stored.
        Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(delegate
        {
            try
            {
                Directory.CreateDirectory(DataDir);
                File.WriteAllText(SettingsFile, new JavaScriptSerializer().Serialize(new
                {
                    left = anchorX, top = anchorY, right = anchorRight, bottom = anchorBottom, mode = mode, tint = tintLevel, sidebarOnLeft = sidebarOnLeft, folded = folded.ToArray(),
                }));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }));
    }

    delegate bool WindowCallback(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder text, int max);
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size, L, T, R, B, WorkL, WorkT, WorkR, WorkB, Flags; }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, int flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int index, int value);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, int flags);
}
