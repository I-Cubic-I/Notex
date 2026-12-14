using System;
using System.IO;
using System.Diagnostics;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Threading.Tasks;

public static class NotexCodexLauncher {
    private static async Task Pump(Stream source, Stream destination) {
        byte[] buffer = new byte[65536]; int count;
        while ((count = await source.ReadAsync(buffer, 0, buffer.Length)) > 0) {
            await destination.WriteAsync(buffer, 0, count);
            await destination.FlushAsync();
        }
    }
    private static string Quote(string value) {
        var result = new StringBuilder("\""); int slashes = 0;
        foreach (char character in value) {
            if (character == '\\') { slashes++; continue; }
            if (character == '"') { result.Append('\\', slashes * 2 + 1); result.Append('"'); slashes = 0; continue; }
            result.Append('\\', slashes); slashes = 0; result.Append(character);
        }
        result.Append('\\', slashes * 2); result.Append('"'); return result.ToString();
    }
    public static int Main(string[] args) {
        byte[] token = null;
        try {
            // The only file exposed on PATH lives in the private bin directory.
            string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
            var config = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "config.json")));
            bool bridge = (bool)config["enabled"] &&
                Environment.GetEnvironmentVariable("CODEX_INTERNAL_ORIGINATOR_OVERRIDE") == "codex_vscode" &&
                Array.IndexOf(args, "app-server") >= 0;
            string entry = (string)config["entryPath"];
            var start = new ProcessStartInfo((string)config["nodePath"]);
            start.Arguments = Quote(bridge ? entry : Path.Combine(Path.GetDirectoryName(entry), "plain.mjs"));
            foreach (string argument in args) start.Arguments += " " + Quote(argument);
            start.UseShellExecute = false;
            start.EnvironmentVariables.Remove("NOTEX_LOCAL_BRIDGE_TOKEN");
            if (!bridge) {
                // Normal terminal calls inherit the console; never unlock the bridge credential.
                using (var cli = Process.Start(start)) { cli.WaitForExit(); return cli.ExitCode; }
            }
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true; start.RedirectStandardOutput = true; start.RedirectStandardError = true;
            token = ProtectedData.Unprotect(Convert.FromBase64String((string)config["protectedToken"]), null, DataProtectionScope.CurrentUser);
            start.EnvironmentVariables["NOTEX_LOCAL_BRIDGE_TOKEN"] = Encoding.UTF8.GetString(token);
            using (var process = Process.Start(start)) {
                start.EnvironmentVariables.Remove("NOTEX_LOCAL_BRIDGE_TOKEN");
                var input = Task.Run(async () => {
                    try { await Pump(Console.OpenStandardInput(), process.StandardInput.BaseStream); }
                    catch (IOException) { }
                    finally { try { process.StandardInput.Close(); } catch (InvalidOperationException) { } }
                });
                var output = Pump(process.StandardOutput.BaseStream, Console.OpenStandardOutput());
                var error = Pump(process.StandardError.BaseStream, Console.OpenStandardError());
                process.WaitForExit(); Task.WaitAll(output, error); return process.ExitCode;
            }
        } catch {
            Console.Error.WriteLine("Notex Codex launcher failed. Check bridge setup for this Windows account."); return 1;
        } finally { if (token != null) Array.Clear(token, 0, token.Length); }
    }
}
