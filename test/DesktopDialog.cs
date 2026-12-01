using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// Drive only the named native dialog belonging to this test's Electron process.
internal static class DesktopDialog
{
    private delegate bool VisitWindow(IntPtr handle, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(VisitWindow visit, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, StringBuilder title, int length);

    [STAThread]
    private static int Main(string[] args)
    {
        int pid = int.Parse(args[0]);
        var buttons = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
        var deadline = DateTime.UtcNow.AddSeconds(12);
        var observed = new HashSet<string>();
        do
        {
            IntPtr match = IntPtr.Zero;
            EnumWindows(delegate(IntPtr handle, IntPtr unused)
            {
                int owner;
                GetWindowThreadProcessId(handle, out owner);
                if (owner != pid) return true;
                var title = new StringBuilder(512);
                GetWindowText(handle, title, title.Capacity);
                if (title.Length > 0) observed.Add(title.ToString());
                if (title.ToString() != args[1]) return true;
                match = handle;
                return false;
            }, IntPtr.Zero);
            if (match != IntPtr.Zero)
            {
                try
                {
                    var window = AutomationElement.FromHandle(match);
                    foreach (AutomationElement button in window.FindAll(TreeScope.Descendants, buttons))
                    {
                        var label = button.Current.Name.Replace("&", "");
                        observed.Add(args[1] + " / " + label);
                        if (!label.Equals(args[2], StringComparison.OrdinalIgnoreCase)) continue;
                        ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
                        return 0;
                    }
                }
                catch (ElementNotAvailableException) { /* Dialog closed during enumeration. */ }
            }
            Thread.Sleep(100);
        } while (DateTime.UtcNow < deadline);
        Console.Error.WriteLine("Missing {0} / {1}. Saw {2}", args[1], args[2], string.Join(", ", observed));
        return 1;
    }
}
