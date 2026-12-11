using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("MACST")]
[assembly: AssemblyDescription("多智能体岗位胜任力情境测验")]
[assembly: AssemblyProduct("MACST")]
[assembly: AssemblyVersion("13.1.0.0")]
[assembly: AssemblyFileVersion("13.1.0.0")]

internal static class Launcher
{
    private const string ProgramFile = "MACST-Desktop.exe";
    private const string SetupTitle = "MACST";

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            string localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrWhiteSpace(localData))
                localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string home = Path.GetFullPath(Path.Combine(localData, "MACST"));
            string cache = Path.Combine(home, "r");
            string destination = Path.Combine(cache, PayloadInfo.Id);
            if (IsPrepared(destination))
            {
                StartDesktop(destination, home);
                return;
            }
            FirstLaunch(home, cache, destination);
        }
        catch (Exception error)
        {
            ShowError(error);
        }
    }

    private static bool IsPrepared(string dir)
    {
        string marker = Path.Combine(dir, ".ready");
        return File.Exists(marker) && File.ReadAllText(marker) == PayloadInfo.Id
            && File.Exists(Path.Combine(dir, ProgramFile))
            && File.Exists(Path.Combine(dir, "resources", "app", "main.cjs"))
            && File.Exists(Path.Combine(dir, "resources", "product", "baseline.db"));
    }

    private static void FirstLaunch(string home, string cache, string destination)
    {
        using (var splash = new Form())
        {
            splash.Text = SetupTitle;
            splash.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            splash.StartPosition = FormStartPosition.CenterScreen;
            splash.FormBorderStyle = FormBorderStyle.FixedDialog;
            splash.MaximizeBox = false;
            splash.MinimizeBox = false;
            splash.ControlBox = false;
            splash.ClientSize = new Size(400, 122);
            splash.BackColor = Color.FromArgb(16, 23, 34);
            var title = new Label {
                Text = "正在准备 MACST",
                Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Regular),
                ForeColor = Color.AliceBlue,
                Location = new Point(22, 16),
                AutoSize = true,
            };
            var subtitle = new Label {
                Text = "首次打开会准备本机运行环境。",
                Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Regular),
                ForeColor = Color.LightSteelBlue,
                Location = new Point(24, 51),
                AutoSize = true,
            };
            var progress = new ProgressBar {
                Location = new Point(24, 83), Size = new Size(350, 11), Maximum = 100,
            };
            splash.Controls.AddRange(new Control[] { title, subtitle, progress });
            splash.Shown += async delegate
            {
                var reporter = new Progress<int>(value => { if (!progress.IsDisposed) progress.Value = value; });
                try
                {
                    await Task.Run(() => Unpack(cache, destination, reporter));
                    StartDesktop(destination, home);
                }
                catch (Exception error)
                {
                    ShowError(error);
                }
                finally
                {
                    splash.Close();
                }
            };
            Application.Run(splash);
        }
    }

    private static void Unpack(string cache, string destination, IProgress<int> progress)
    {
        string name;
        using (var sha = SHA256.Create())
        {
            name = @"Local\MACST.Extract." + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(cache.ToUpperInvariant()))).Replace("-", "");
        }
        using (var gate = new Mutex(false, name))
        {
            bool acquired = false;
            try
            {
                try { acquired = gate.WaitOne(TimeSpan.FromMinutes(3)); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new IOException("另一个 MACST 窗口仍在准备运行环境。");
                if (IsPrepared(destination)) return;

                Directory.CreateDirectory(cache);
                if ((File.GetAttributes(cache) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("MACST 运行目录需要保存在本机的普通文件夹中。");
                var stage = destination + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                Directory.CreateDirectory(stage);
                ExtractArchive(stage, progress);
                File.WriteAllText(Path.Combine(stage, ".ready"), PayloadInfo.Id);
                if (!IsPrepared(stage)) throw new IOException("运行环境文件不完整。");
                if (Directory.Exists(destination))
                    Directory.Move(destination, destination + "-repair-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                Directory.Move(stage, destination);
            }
            finally
            {
                if (acquired) gate.ReleaseMutex();
            }
        }
    }

    private static void ExtractArchive(string stage, IProgress<int> progress)
    {
        string prefix = Path.GetFullPath(stage) + Path.DirectorySeparatorChar;
        using (Stream embedded = Assembly.GetExecutingAssembly().GetManifestResourceStream("MACST.Payload"))
        {
            if (embedded == null) throw new IOException("找不到随附的运行环境。");
            using (var zip = new ZipArchive(embedded, ZipArchiveMode.Read, false))
            {
                long total = 0;
                foreach (ZipArchiveEntry item in zip.Entries) total += item.Length;
                long extracted = 0;
                var buffer = new byte[1024 * 256];
                int lastProgress = -1;
                foreach (ZipArchiveEntry item in zip.Entries)
                {
                    if (item.FullName.Contains(":")) throw new IOException("安装包中的文件名无效。");
                    string file = Path.GetFullPath(Path.Combine(stage, item.FullName.Replace('/', Path.DirectorySeparatorChar)));
                    if (!file.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                        throw new IOException("安装包中的文件路径无效。");
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    using (Stream source = item.Open())
                    using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None, buffer.Length))
                    {
                        int read;
                        while ((read = source.Read(buffer, 0, buffer.Length)) != 0)
                        {
                            output.Write(buffer, 0, read);
                            extracted += read;
                            int current = (int)(100 * extracted / Math.Max(1, total));
                            if (current != lastProgress)
                            {
                                progress.Report(current);
                                lastProgress = current;
                            }
                        }
                    }
                }
            }
        }
    }

    private static void StartDesktop(string directory, string home)
    {
        var info = new ProcessStartInfo {
            FileName = Path.Combine(directory, ProgramFile),
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var variable in new[] {
            "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ASAR", "NODE_OPTIONS",
            "NODE_PATH", "ELECTRON_ENABLE_LOGGING", "CHROME_LOG_FILE",
        }) info.EnvironmentVariables.Remove(variable);
        info.EnvironmentVariables["MACST_DESKTOP_HOME"] = home;
        using (Process desktop = Process.Start(info))
        {
            if (desktop == null) throw new IOException("无法打开 MACST 应用窗口。");
        }
    }

    private static void ShowError(Exception error)
    {
        MessageBox.Show("MACST 启动失败。确认本机有可用存储空间后，请重新打开。\r\n\r\n" + error.Message,
            SetupTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
