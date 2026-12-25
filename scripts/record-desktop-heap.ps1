# record-desktop-heap.ps1
# Prints what is known about desktop heap, for a Windows CI run where a process
# ended with 0xC0000142 (STATUS_DLL_INIT_FAILED). The cause is unknown. A full
# desktop heap is one suspect; on these runners cmd.exe and powershell.exe still
# started with this desktop's heap full. Reports only: it never fails, and it
# changes no verdict.

$ErrorActionPreference = "Continue"

try {
    if (-not ("DesktopHeap" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DesktopHeap {
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowExW(uint exStyle, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformationW(IntPtr obj, int index, byte[] info, int length, out int needed);
    [DllImport("user32.dll")] static extern uint GetGuiResources(IntPtr process, uint flags);

    static readonly List<IntPtr> windows = new List<IntPtr>();
    const int TitleKB = 4;
    public static bool Full;
    public static int Error;

    // Fill takes what is left of this desktop's heap, in windows nobody sees
    // whose titles live there, and returns how much that was in KB. A process may
    // own 10,000 windows, so it stops at 9,000. Release gives it back.
    public static int Fill() {
        string title = new string('x', TitleKB * 512 - 1);
        Full = false;
        while (!Full && windows.Count < 9000) {
            IntPtr w = CreateWindowExW(0, "Static", title, 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (w == IntPtr.Zero) { Error = Marshal.GetLastWin32Error(); Full = true; } else windows.Add(w);
        }
        return windows.Count * TitleKB;
    }
    public static void Release() {
        foreach (IntPtr w in windows) DestroyWindow(w);
        windows.Clear();
    }

    static byte[] Info(IntPtr obj, int index) {
        byte[] info = new byte[512]; int needed;
        if (!GetUserObjectInformationW(obj, index, info, info.Length, out needed)) return new byte[0];
        Array.Resize(ref info, needed);
        return info;
    }
    static string Name(IntPtr obj) { return Encoding.Unicode.GetString(Info(obj, 2)).TrimEnd('\0'); }
    public static string Desktop() { return Name(GetProcessWindowStation()) + "\\" + Name(GetThreadDesktop(GetCurrentThreadId())); }
    public static int SizeKB() {
        byte[] size = Info(GetThreadDesktop(GetCurrentThreadId()), 5);
        return size.Length < 4 ? -1 : BitConverter.ToInt32(size, 0);
    }
    public static uint UserObjects(IntPtr process) { return GetGuiResources(process, 1); }
}
'@
    }

    Write-Host "== Desktop heap at $(Get-Date -Format o) =="

    # Windows itself notes every kind of exhaustion here, also one that is over.
    try {
        $boot = (Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 30).LastBootUpTime
        $events = @(Get-WinEvent -FilterHashtable @{ LogName = "System"; StartTime = $boot } -ErrorAction SilentlyContinue |
            Where-Object { $_.ProviderName -match "Win32k|Application Popup" })
        Write-Host "Win32k and Application Popup events since boot ($($boot.ToString('o'))): $($events.Count)"
        $events | Select-Object -First 20 | ForEach-Object {
            Write-Host ("  {0:o} {1} {2}: {3}" -f $_.TimeCreated, $_.ProviderName, $_.Id, ($_.Message -replace "\s+", " "))
        }
    } catch { Write-Host "Events could not be read: $_" }

    $sections = (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\SubSystems").Windows
    Write-Host "Configured sizes: $([regex]::Match($sections, 'SharedSection=\S+').Value) (KB: shared, interactive desktop, other desktop)"

    $os = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 30
    $processes = @(Get-Process)
    Write-Host ("Processes: {0}, handles: {1}, free memory: {2} MB, free commit: {3} MB" -f $processes.Count,
        ($processes | Measure-Object HandleCount -Sum).Sum, [int]($os.FreePhysicalMemory / 1KB), [int]($os.FreeVirtualMemory / 1KB))
    $users = $processes | ForEach-Object {
        $n = 0; try { $n = [DesktopHeap]::UserObjects($_.Handle) } catch {}
        [pscustomobject]@{ Name = $_.ProcessName; Session = $_.SessionId; Objects = $n }
    } | Where-Object Objects -gt 0 | Sort-Object Objects -Descending
    Write-Host "USER objects: $(($users | Select-Object -First 12 | ForEach-Object { "$($_.Name)[session $($_.Session)]=$($_.Objects)" }) -join ' ')"

    # Last, because it fills the heap for a moment. Windows notes that too, once.
    try { $free = [DesktopHeap]::Fill() } finally { [DesktopHeap]::Release() }
    $atLeast = if ([DesktopHeap]::Full) { "" } else { "at least " }
    Write-Host "Desktop $([DesktopHeap]::Desktop()): $([DesktopHeap]::SizeKB()) KB, $atLeast$free KB of it could be filled (filled for this at $(Get-Date -Format o); an event 243 of that time is from this)"
    if ([DesktopHeap]::Full) { Write-Host "The window that no longer fitted failed with error $([DesktopHeap]::Error)" }
} catch {
    Write-Host "Desktop heap could not be recorded: $_"
}
