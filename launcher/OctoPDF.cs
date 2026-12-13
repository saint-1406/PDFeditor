// OCTO PDF Editor для Windows (portable): маленький запускатор.
//
// Поднимает HTTP-сервер только на 127.0.0.1, отдаёт папку app рядом с собой и открывает её в окне
// Edge (или Chrome) без адресной строки — как обычную программу. Файл, с которым запустили
// программу («Открыть с помощью», перетаскивание на значок), страница забирает через /__octo/open.
// Вторая копия не поднимает второй сервер: передаёт свой файл первой и закрывается.
// Сервер завершается сам, когда окно приложения перестаёт отзываться (страница шлёт /__octo/ping).
//
// Сборка (входит в .NET Framework 4, есть в любой Windows 10/11):
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /win32icon:icon.ico /out:"OCTO PDF Editor.exe" OctoPDF.cs
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("OCTO PDF Editor")]
[assembly: AssemblyProduct("OCTO PDF Editor")]
[assembly: AssemblyCompany("OCTO")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class OctoPdf
{
    const int PreferredPort = 47815;
    static string root;
    static int port;
    static readonly object gate = new object();
    static string pendingPath;
    static DateTime lastPing = DateTime.UtcNow;
    static DateTime graceUntil = DateTime.UtcNow.AddSeconds(90);
    static string dataDir;

    [STAThread]
    static int Main(string[] args)
    {
        dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OCTO PDF Editor");
        Directory.CreateDirectory(dataDir);
        string file = args.Length > 0 && File.Exists(args[0]) ? Path.GetFullPath(args[0]) : null;
        root = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        if (!File.Exists(Path.Combine(root, "index.html")))
        {
            MessageBox.Show("Не найдена папка «app» рядом с программой.\nРаспакуйте архив целиком и запускайте из распакованной папки.",
                "OCTO PDF Editor", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        bool first;
        using (var mutex = new Mutex(true, "Local\\OctoPdfEditor.Launcher", out first))
        {
            if (!first)
            {
                if (HandOver(file)) return 0;
                // первая копия не отвечает (зависла или закрывается) — работаем сами
            }
            try { return Serve(file); }
            catch (Exception e) { Log("fatal: " + e); MessageBox.Show(e.Message, "OCTO PDF Editor", MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }
            finally { if (first) try { mutex.ReleaseMutex(); } catch { } }
        }
    }

    /** Передать файл уже работающей копии. */
    static bool HandOver(string file)
    {
        try
        {
            int p = int.Parse(File.ReadAllText(Path.Combine(dataDir, "port.txt")).Trim());
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + p + "/__octo/activate");
            req.Method = "POST";
            req.Timeout = 3000;
            byte[] body = Encoding.UTF8.GetBytes(file ?? "");
            req.ContentLength = body.Length;
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var r = (HttpWebResponse)req.GetResponse()) return r.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static int Serve(string file)
    {
        TcpListener listener;
        try { listener = new TcpListener(IPAddress.Loopback, PreferredPort); listener.Start(); }
        catch (SocketException) { listener = new TcpListener(IPAddress.Loopback, 0); listener.Start(); }
        port = ((IPEndPoint)listener.LocalEndpoint).Port;
        File.WriteAllText(Path.Combine(dataDir, "port.txt"), port.ToString());
        pendingPath = file;
        Log("start on port " + port + (file != null ? " with " + file : ""));

        new Thread(() =>
        {
            while (true)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); } catch { return; }
                ThreadPool.QueueUserWorkItem(_ => Handle(c));
            }
        }) { IsBackground = true }.Start();

        OpenWindow();
        // ждём, пока окно приложения живо
        while (true)
        {
            Thread.Sleep(2000);
            DateTime now = DateTime.UtcNow;
            lock (gate)
            {
                if (now > graceUntil && (now - lastPing).TotalSeconds > 150) break;
            }
        }
        Log("stop");
        try { File.Delete(Path.Combine(dataDir, "port.txt")); } catch { }
        listener.Stop();
        return 0;
    }

    static string Url { get { return "http://127.0.0.1:" + port + "/?octo"; } }

    static void OpenWindow()
    {
        lock (gate) graceUntil = DateTime.UtcNow.AddSeconds(90);
        string browser = FindBrowser();
        if (browser != null)
        {
            string profile = Path.Combine(dataDir, "Browser");
            var psi = new ProcessStartInfo(browser,
                "--app=\"" + Url + "\" --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check " +
                "--disable-features=Translate --window-size=1360,900");
            psi.UseShellExecute = false;
            try { Process.Start(psi); return; } catch (Exception e) { Log("browser: " + e.Message); }
        }
        Process.Start(Url);   // браузер по умолчанию
    }

    static string FindBrowser()
    {
        foreach (string exe in new[] { "msedge.exe", "chrome.exe" })
        {
            foreach (RegistryKey hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                try
                {
                    using (var k = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                    {
                        string p = k != null ? k.GetValue(null) as string : null;
                        if (!string.IsNullOrEmpty(p) && File.Exists(p.Trim('"'))) return p.Trim('"');
                    }
                }
                catch { }
            }
        }
        string[] guesses = {
            Environment.ExpandEnvironmentVariables(@"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
            Environment.ExpandEnvironmentVariables(@"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
            Environment.ExpandEnvironmentVariables(@"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
            Environment.ExpandEnvironmentVariables(@"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
        };
        foreach (string g in guesses) if (File.Exists(g)) return g;
        return null;
    }

    /* ---------- HTTP ---------- */
    static readonly Dictionary<string, string> Types = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".mjs", "text/javascript; charset=utf-8" },
        { ".css", "text/css; charset=utf-8" }, { ".json", "application/json" }, { ".webmanifest", "application/manifest+json" },
        { ".svg", "image/svg+xml" }, { ".png", "image/png" }, { ".ico", "image/x-icon" }, { ".ttf", "font/ttf" },
        { ".pfb", "application/octet-stream" }, { ".bcmap", "application/octet-stream" }, { ".wasm", "application/wasm" },
        { ".pdf", "application/pdf" }, { ".txt", "text/plain; charset=utf-8" },
    };

    static void Handle(TcpClient c)
    {
        try
        {
            using (c)
            using (NetworkStream ns = c.GetStream())
            {
                ns.ReadTimeout = 10000;
                string head = ReadHead(ns);
                if (head == null) return;
                string[] lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] rl = lines[0].Split(' ');
                if (rl.Length < 2) return;
                string method = rl[0], target = rl[1];
                var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int k = lines[i].IndexOf(':');
                    if (k > 0) headers[lines[i].Substring(0, k).Trim()] = lines[i].Substring(k + 1).Trim();
                }
                // только свои: защита от чужих сайтов, которые подставляют имя 127.0.0.1 (DNS rebinding)
                string host;
                if (!headers.TryGetValue("Host", out host) || (host != "127.0.0.1:" + port && host != "localhost:" + port))
                { Send(ns, 403, "text/plain", Encoding.UTF8.GetBytes("forbidden"), null); return; }
                byte[] body = new byte[0];
                string len;
                if (headers.TryGetValue("Content-Length", out len))
                {
                    int n = Math.Min(int.Parse(len), 1 << 20);
                    body = new byte[n];
                    int read = 0;
                    while (read < n) { int r = ns.Read(body, read, n - read); if (r <= 0) break; read += r; }
                }
                string path = Uri.UnescapeDataString(target.Split('?')[0]);
                Route(ns, method, path, body);
            }
        }
        catch (Exception e) { Log("request: " + e.Message); }
    }

    static void Route(NetworkStream ns, string method, string path, byte[] body)
    {
        if (path == "/__octo/info")
        {
            Send(ns, 200, "application/json", Encoding.UTF8.GetBytes("{\"app\":\"octo-pdf\",\"version\":\"1.0.0\"}"), null);
            return;
        }
        if (path == "/__octo/ping") { lock (gate) lastPing = DateTime.UtcNow; Send(ns, 204, null, null, null); return; }
        if (path == "/__octo/bye") { lock (gate) { lastPing = DateTime.UtcNow.AddSeconds(-140); graceUntil = DateTime.UtcNow; } Send(ns, 204, null, null, null); return; }
        if (path == "/__octo/activate" && method == "POST")
        {
            string file = Encoding.UTF8.GetString(body).Trim();
            bool alive;
            lock (gate)
            {
                if (file.Length > 0 && File.Exists(file)) pendingPath = file;
                alive = (DateTime.UtcNow - lastPing).TotalSeconds < 40;
            }
            Send(ns, 200, "text/plain", Encoding.UTF8.GetBytes("ok"), null);
            if (!alive || file.Length == 0) OpenWindow();
            return;
        }
        if (path == "/__octo/open")
        {
            string file;
            lock (gate) { file = pendingPath; pendingPath = null; }
            if (file == null) { Send(ns, 204, null, null, null); return; }
            byte[] data;
            try { data = File.ReadAllBytes(file); }
            catch (Exception e) { Log("open: " + e.Message); Send(ns, 204, null, null, null); return; }
            Send(ns, 200, "application/pdf", data, "X-File-Name: " + Uri.EscapeDataString(Path.GetFileName(file)) + "\r\n");
            return;
        }
        if (method != "GET" && method != "HEAD") { Send(ns, 405, "text/plain", Encoding.UTF8.GetBytes("method"), null); return; }
        if (path.EndsWith("/")) path += "index.html";
        string full = Path.GetFullPath(Path.Combine(root, path.TrimStart('/').Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        { Send(ns, 404, "text/plain", Encoding.UTF8.GetBytes("not found"), null); return; }
        string type;
        if (!Types.TryGetValue(Path.GetExtension(full), out type)) type = "application/octet-stream";
        Send(ns, 200, type, method == "HEAD" ? new byte[0] : File.ReadAllBytes(full), "Cache-Control: no-cache\r\n");
    }

    static string ReadHead(NetworkStream ns)
    {
        var buf = new List<byte>(1024);
        int b, state = 0;
        while ((b = ns.ReadByte()) >= 0)
        {
            buf.Add((byte)b);
            state = (b == '\r' && (state == 0 || state == 2)) ? state + 1 : (b == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
            if (state == 4) return Encoding.ASCII.GetString(buf.ToArray(), 0, buf.Count - 4);
            if (buf.Count > 32768) return null;
        }
        return null;
    }

    static void Send(NetworkStream ns, int code, string type, byte[] body, string extra)
    {
        string reason = code == 200 ? "OK" : code == 204 ? "No Content" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : "Error";
        var sb = new StringBuilder();
        sb.Append("HTTP/1.1 ").Append(code).Append(' ').Append(reason).Append("\r\n");
        if (type != null) sb.Append("Content-Type: ").Append(type).Append("\r\n");
        sb.Append("Content-Length: ").Append(body != null ? body.Length : 0).Append("\r\n");
        sb.Append("X-Content-Type-Options: nosniff\r\nConnection: close\r\n");
        if (extra != null) sb.Append(extra);
        sb.Append("\r\n");
        byte[] h = Encoding.ASCII.GetBytes(sb.ToString());
        ns.Write(h, 0, h.Length);
        if (body != null && body.Length > 0) ns.Write(body, 0, body.Length);
    }

    static void Log(string s)
    {
        try
        {
            string f = Path.Combine(dataDir, "launcher.log");
            if (File.Exists(f) && new FileInfo(f).Length > 512 * 1024) File.Delete(f);
            File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + s + Environment.NewLine);
        }
        catch { }
    }
}
