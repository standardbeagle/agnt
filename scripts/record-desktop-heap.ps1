# record-desktop-heap.ps1
# Prints what is known about desktop heap, for a Windows CI run where a process
# ended with 0xC0000142 (STATUS_DLL_INIT_FAILED). The cause is unknown. A full
# desktop heap is one suspect; on these runners cmd.exe and powershell.exe still
# started with this desktop's heap full. Reports only: it never fails, and it
# changes no verdict.
#
# Without parameters it records the state once and fills the heap for a moment to
# see how much was free. -NoFill leaves that out, for use while a test still runs.
#
# -SampleTo writes a CSV line every -IntervalMs until the event "<Signal>-stop" is
# set or process -ParentId ends, and sets "<Signal>-ready" after the first line.
# It never fills the heap. It takes -SliceKB, gives it back at once and notes
# whether it fitted. So it holds that much heap for a few milliseconds itself, and
# it misses a shortage that comes and goes between two samples.
#
# -Summarize prints what such a file says.

param(
    [switch]$NoFill,
    [string]$SampleTo,
    [string]$Signal,
    [int]$ParentId,
    [int]$SliceKB = 2048,
    [int]$IntervalMs = 50,
    [string]$Summarize
)

$ErrorActionPreference = "Continue"

function Write-SampleSummary($path) {
    $samples = @(Import-Csv $path)
    if ($samples.Count -eq 0) { Write-Host "Desktop heap samples: none in $path"; return }
    $style = [Globalization.DateTimeStyles]::RoundtripKind
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $times = @($samples | ForEach-Object { [datetime]::Parse($_.Time, $culture, $style) })
    $longest = 0.0; $longestAt = $times[0]
    for ($i = 1; $i -lt $times.Count; $i++) {
        $gap = ($times[$i] - $times[$i - 1]).TotalMilliseconds
        if ($gap -gt $longest) { $longest = $gap; $longestAt = $times[$i - 1] }
    }
    function Get-Range($column) {
        $m = $samples | Measure-Object $column -Minimum -Maximum
        "$($m.Minimum) to $($m.Maximum)"
    }
    $slice = $samples[0].SliceKB
    $short = @($samples | Where-Object { [int]$_.FittedKB -lt [int]$_.SliceKB })

    Write-Host "== Desktop heap samples, $($samples[0].Time) to $($samples[-1].Time) =="
    Write-Host ("Samples: {0} in {1:n1} s, longest gap {2:n0} ms after {3:o}" -f $samples.Count, ($times[-1] - $times[0]).TotalSeconds, $longest, $longestAt)
    Write-Host "A slice of $slice KB did not fit in $($short.Count) of $($samples.Count) samples"
    $short | Select-Object -First 20 | ForEach-Object { Write-Host "  $($_.Time) only $($_.FittedKB) KB fitted, error $($_.Error)" }
    Write-Host ("Slice held for at most {0} ms" -f ($samples | Measure-Object ProbeMs -Maximum).Maximum)
    Write-Host "Processes: $(Get-Range Processes), handles: $(Get-Range Handles), USER objects in the session: $(Get-Range UserObjects)"
    Write-Host "Free commit: $(Get-Range FreeCommitMB) MB, highest commit since boot: $($samples[-1].PeakCommitMB) MB"
}

if ($Summarize) {
    try { Write-SampleSummary $Summarize } catch { Write-Host "Desktop heap samples could not be read: $_" }
    return
}

try {
    if (-not ("DesktopHeap" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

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

    [StructLayout(LayoutKind.Sequential)]
    struct PerformanceInfo {
        public uint Size;
        public UIntPtr CommitTotal, CommitLimit, CommitPeak, PhysicalTotal, PhysicalAvailable, SystemCache, KernelTotal, KernelPaged, KernelNonpaged, PageSize;
        public uint Handles, Processes, Threads;
    }
    [DllImport("kernel32.dll", EntryPoint = "K32GetPerformanceInfo", SetLastError = true)]
    static extern bool GetPerformanceInfo(out PerformanceInfo info, uint size);

    static readonly List<IntPtr> windows = new List<IntPtr>();
    public static bool Full;
    public static int Error;

    // Fill takes what is left of this desktop's heap and returns how much that
    // was in KB. A process may own 10,000 windows, so it stops at 9,000.
    public static int Fill() { return Take(9000 * 4, 4); }

    // Take takes up to limitKB of this desktop's heap, in windows nobody sees
    // whose titles of titleKB live there, and returns how much it got. Larger
    // titles are quicker, smaller ones find more. Release gives it back.
    static int Take(int limitKB, int titleKB) {
        string title = new string('x', titleKB * 512 - 1);
        Full = false;
        while (!Full && windows.Count * titleKB < limitKB) {
            IntPtr w = CreateWindowExW(0, "Static", title, 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (w == IntPtr.Zero) { Error = Marshal.GetLastWin32Error(); Full = true; } else windows.Add(w);
        }
        return windows.Count * titleKB;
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

    // Sample writes one line per interval until stop is set or the parent ends.
    // The counts are read before the slice is taken, so it is not in them.
    public static void Sample(string path, int sliceKB, int intervalMs, EventWaitHandle ready, EventWaitHandle stop, int parentId) {
        IntPtr session = new IntPtr(-2); // GR_GLOBAL
        using (Process parent = Process.GetProcessById(parentId))
        using (ManualResetEvent parentEnded = new ManualResetEvent(false))
        using (StreamWriter file = new StreamWriter(path, false, new UTF8Encoding(false))) {
            parentEnded.SafeWaitHandle = new SafeWaitHandle(parent.Handle, false);
            WaitHandle[] ends = new WaitHandle[] { stop, parentEnded };
            file.AutoFlush = true;
            file.WriteLine("Time,SliceKB,FittedKB,Error,ProbeMs,Processes,Handles,UserObjects,FreeCommitMB,PeakCommitMB");
            do {
                string time = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
                PerformanceInfo info;
                if (!GetPerformanceInfo(out info, (uint)Marshal.SizeOf(typeof(PerformanceInfo)))) throw new System.ComponentModel.Win32Exception();
                uint objects = GetGuiResources(session, 1);
                double page = info.PageSize.ToUInt64() / 1048576.0;

                int fitted;
                Stopwatch held = Stopwatch.StartNew();
                try { fitted = Take(sliceKB, 64); } finally { Release(); }
                held.Stop();

                file.WriteLine(string.Format(CultureInfo.InvariantCulture, "{0},{1},{2},{3},{4:0.0},{5},{6},{7},{8:0},{9:0}",
                    time, sliceKB, fitted, Full ? Error : 0, held.Elapsed.TotalMilliseconds, info.Processes, info.Handles, objects,
                    (info.CommitLimit.ToUInt64() - info.CommitTotal.ToUInt64()) * page, info.CommitPeak.ToUInt64() * page));
                ready.Set();
            } while (WaitHandle.WaitAny(ends, intervalMs) == WaitHandle.WaitTimeout);
        }
    }
}
'@
    }

    if ($SampleTo) {
        $ready = [Threading.EventWaitHandle]::OpenExisting("$Signal-ready")
        $stop = [Threading.EventWaitHandle]::OpenExisting("$Signal-stop")
        Write-Host "Sampling desktop $([DesktopHeap]::Desktop()) ($([DesktopHeap]::SizeKB()) KB) every $IntervalMs ms with a slice of $SliceKB KB, process $PID"
        [DesktopHeap]::Sample($SampleTo, $SliceKB, $IntervalMs, $ready, $stop, $ParentId)
        return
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

    if ($NoFill) { return }

    # Last, because it fills the heap for a moment. Windows notes that too, once.
    try { $free = [DesktopHeap]::Fill() } finally { [DesktopHeap]::Release() }
    $atLeast = if ([DesktopHeap]::Full) { "" } else { "at least " }
    Write-Host "Desktop $([DesktopHeap]::Desktop()): $([DesktopHeap]::SizeKB()) KB, $atLeast$free KB of it could be filled (filled for this at $(Get-Date -Format o); an event 243 of that time is from this)"
    if ([DesktopHeap]::Full) { Write-Host "The window that no longer fitted failed with error $([DesktopHeap]::Error)" }
} catch {
    Write-Host "Desktop heap could not be recorded: $_"
}
