// Starts programs on Windows inside a job object: a box the system keeps around a program and everything it starts, also after the program itself is over and
// wherever its children went. A box can be ended as a whole, says when it is empty, and is ended by the system itself when its last owner is gone. It has a name, by
// which the next server finds one that was left behind all the same.
//
// Node cannot make one. Windows PowerShell, which is part of Windows, can: one hidden copy per server runs the small C# class below, which it compiles when it
// starts. What is asked of a CLI and what it answers does not pass through it, that goes through pipes between Node and the program. Without it nothing is started.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

/**
 * Reads one order per line and writes one line per event, text in base64. Orders: "spawn id name program commandline folder environment in out err", "kill id milliseconds",
 * and "recover id milliseconds" with "name helper created child created" for each box of a dead server. Events: "ready pid created", "spawned id pid created",
 * "failed id step error", "exit id code", "killed id 1", or 0 when something is still in there, and "recovered id" with "ok" or what went wrong for each box.
 * created: when a process was made (FILETIME). Two processes with the same number never have the same.
 *
 * The program is made inside its box, in one step of the system: whatever happens to this helper, there is no moment in which the program exists and is not in there. It is
 * made suspended, and letting it run is the last step that can fail, so after "failed" it never ran. It gets the three
 * pipes and no other handle. Its own handle stays open as long as the box, so that its number is not given out again.
 *
 * Recover ends nothing by its number. It opens a process and looks at it through the handle: as long as that is open the number stays taken, and ending goes through the
 * handle too, so there is no moment in which another process could be in its place. First every old helper is stopped where it is, so that none can make another box. Then
 * every box is ended and seen empty, whether its first program is still there or not. Only then the helpers go, since several boxes can have the same one: Windows ends
 * the boxes of a helper along with it, but would not say when. In the end no box of that name may be left.
 * For the C# 5 compiler that comes with Windows, and without line comments: it is sent as one line.
 */
export const JOB_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SlabJobs {
  [StructLayout(LayoutKind.Sequential)]
  struct SecurityAttributes { public int Length; public IntPtr Descriptor; public int Inherit; }
  [StructLayout(LayoutKind.Sequential)]
  struct StartupInfoEx {
    public int Size; public IntPtr Reserved, Desktop, Title;
    public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
    public short ShowWindow, Reserved2Size;
    public IntPtr Reserved2, StdIn, StdOut, StdErr, Attributes;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct Limits {
    public long ProcessTime, JobTime; public uint Flags; public UIntPtr MinSet, MaxSet; public uint Active;
    public UIntPtr Affinity; public uint Priority, Scheduling;
    public ulong Io1, Io2, Io3, Io4, Io5, Io6;
    public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }

  const string K = "kernel32.dll";
  [DllImport(K, SetLastError = true, ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport(K, SetLastError = true, ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, int size);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, int size, IntPtr used);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport(K, SetLastError = true, ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, ref SecurityAttributes security, uint how, uint flags, IntPtr template);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr used);
  [DllImport(K, ExactSpelling = true)]
  static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport(K, SetLastError = true, ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string program, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfoEx startup, out ProcessInfo info);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool GetProcessTimes(IntPtr process, out long created, out long ended, out long kernel, out long user);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern uint ResumeThread(IntPtr thread);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport(K, ExactSpelling = true)]
  static extern IntPtr GetCurrentProcess();
  [DllImport(K, ExactSpelling = true)]
  static extern int GetCurrentProcessId();
  [DllImport(K, SetLastError = true, ExactSpelling = true)]
  static extern bool ProcessIdToSessionId(int pid, out int session);
  [DllImport(K, SetLastError = true, ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageNameW(IntPtr process, uint form, StringBuilder name, ref int size);
  [DllImport("ntdll.dll", ExactSpelling = true)]
  static extern int NtSuspendProcess(IntPtr process);

  sealed class Failure : Exception {
    public readonly int Code;
    public Failure(string step, int code) : base(step) { Code = code; }
  }
  sealed class Job { public IntPtr Box, Process; public Thread Watcher; }
  sealed class Left { public string Name, Problem; public int Helper, Child; public long HelperMade, ChildMade; public IntPtr Held; public bool Mine; }

  static readonly IntPtr None = new IntPtr(-1);
  static readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
  static readonly object writing = new object();
  static Stream output;

  static void Say(string line) {
    byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
    lock (writing) {
      try { output.Write(bytes, 0, bytes.Length); output.Flush(); }
      catch (IOException) { Environment.Exit(1); }
    }
  }
  static void Must(bool worked, string step) {
    if (!worked) throw new Failure(step, Marshal.GetLastWin32Error());
  }
  static string Text(string field) { return Encoding.UTF8.GetString(Convert.FromBase64String(field)); }
  static Thread Start(ThreadStart work) {
    Thread thread = new Thread(work);
    thread.IsBackground = true;
    thread.Start();
    return thread;
  }

  public static void Run(TextReader input, Stream events) {
    output = events;
    Say("ready " + GetCurrentProcessId() + " " + Made(GetCurrentProcess()));
    string line;
    while ((line = input.ReadLine()) != null) {
      string[] w = line.Split(' ');
      if (w[0] == "spawn" && w.Length == 10) Spawn(w);
      else if (w[0] == "kill" && w.Length == 3) Start(delegate { Kill(w[1], int.Parse(w[2])); });
      else if (w[0] == "recover" && w.Length % 5 == 3) Start(delegate { Recover(w); });
    }
  }

  static long Made(IntPtr process) {
    long created, ended, kernel, user;
    Must(GetProcessTimes(process, out created, out ended, out kernel, out user), "GetProcessTimes");
    return created;
  }

  static void Spawn(string[] w) {
    string id = w[1];
    Job job = new Job();
    ProcessInfo made = new ProcessInfo();
    IntPtr[] std = { None, None, None };
    IntPtr list = IntPtr.Zero, handles = IntPtr.Zero, boxes = IntPtr.Zero, environment = IntPtr.Zero;
    bool listed = false;
    try {
      SecurityAttributes inherit = new SecurityAttributes();
      inherit.Length = Marshal.SizeOf(typeof(SecurityAttributes));
      inherit.Inherit = 1;
      for (int i = 0; i < 3; i++) {
        /* GENERIC_READ and FILE_WRITE_ATTRIBUTES, or GENERIC_WRITE and FILE_READ_ATTRIBUTES: what Node gives a child of its own. OPEN_EXISTING, not overlapped */
        std[i] = CreateFileW(Text(w[7 + i]), i == 0 ? 0x80000100u : 0x40000080u, 0, ref inherit, 3, 0, IntPtr.Zero);
        Must(std[i] != None, "CreateFileW");
      }

      job.Box = CreateJobObjectW(IntPtr.Zero, Text(w[2]));
      Must(job.Box != IntPtr.Zero && Marshal.GetLastWin32Error() != 183, "CreateJobObjectW"); /* ERROR_ALREADY_EXISTS: somebody else's box */
      Limits limits = new Limits();
      limits.Flags = 0x2000; /* JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, and nothing that lets a child out */
      Must(SetInformationJobObject(job.Box, 9, ref limits, Marshal.SizeOf(typeof(Limits))), "SetInformationJobObject");

      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
      list = Marshal.AllocHGlobal(size);
      Must(InitializeProcThreadAttributeList(list, 2, 0, ref size), "InitializeProcThreadAttributeList");
      listed = true;
      handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
      Marshal.Copy(std, 0, handles, 3);
      /* PROC_THREAD_ATTRIBUTE_HANDLE_LIST */
      Must(UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handles, new IntPtr(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");
      /* PROC_THREAD_ATTRIBUTE_JOB_LIST. Both lists have to stay where they are until the process is made */
      boxes = Marshal.AllocHGlobal(IntPtr.Size);
      Marshal.WriteIntPtr(boxes, job.Box);
      Must(UpdateProcThreadAttribute(list, 0, new IntPtr(0x2000D), boxes, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");

      StartupInfoEx startup = new StartupInfoEx();
      startup.Size = Marshal.SizeOf(typeof(StartupInfoEx));
      startup.Flags = 0x100; /* STARTF_USESTDHANDLES */
      startup.StdIn = std[0]; startup.StdOut = std[1]; startup.StdErr = std[2];
      startup.Attributes = list;
      environment = Marshal.StringToHGlobalUni(Text(w[6]));
      /* CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, CREATE_NO_WINDOW */
      Must(CreateProcessW(Text(w[3]), new StringBuilder(Text(w[4])), IntPtr.Zero, IntPtr.Zero, true, 0x4u | 0x400u | 0x80000u | 0x8000000u, environment, Text(w[5]), ref startup, out made), "CreateProcessW");
      job.Process = made.Process;
      long created = Made(made.Process);
      job.Watcher = Start(delegate {
        uint code;
        WaitForSingleObject(job.Process, 0xFFFFFFFFu);
        Say("exit " + id + " " + (GetExitCodeProcess(job.Process, out code) ? code.ToString() : "1"));
      });
      lock (jobs) jobs[id] = job;
      Must(ResumeThread(made.Thread) != 0xFFFFFFFFu, "ResumeThread");
      Say("spawned " + id + " " + made.ProcessId + " " + created);
    } catch (Exception e) {
      Failure failure = e as Failure;
      lock (jobs) jobs.Remove(id);
      if (made.Process != IntPtr.Zero) {
        TerminateProcess(made.Process, 1);
        if (job.Watcher != null) job.Watcher.Join();
        CloseHandle(made.Process);
      }
      if (job.Box != IntPtr.Zero) CloseHandle(job.Box);
      Say("failed " + id + " " + (failure == null ? e.GetType().Name : failure.Message) + " " + (failure == null ? 0 : failure.Code));
    } finally {
      foreach (IntPtr handle in std) if (handle != None) CloseHandle(handle);
      if (made.Thread != IntPtr.Zero) CloseHandle(made.Thread);
      if (listed) DeleteProcThreadAttributeList(list);
      Marshal.FreeHGlobal(list);
      Marshal.FreeHGlobal(handles);
      Marshal.FreeHGlobal(boxes);
      Marshal.FreeHGlobal(environment);
    }
  }

  static int Inside(IntPtr box) {
    IntPtr info = Marshal.AllocHGlobal(4096);
    try {
      /* JobObjectBasicProcessIdList starts with NumberOfAssignedProcesses, also when the list does not fit (ERROR_MORE_DATA) */
      Marshal.WriteInt32(info, -1);
      bool told = QueryInformationJobObject(box, 3, info, 4096, IntPtr.Zero) || Marshal.GetLastWin32Error() == 234;
      return told ? Marshal.ReadInt32(info) : -1;
    } finally { Marshal.FreeHGlobal(info); }
  }

  /* Again and again, for what was just being started in there */
  static bool Empty(IntPtr box, int ms) {
    System.Diagnostics.Stopwatch time = System.Diagnostics.Stopwatch.StartNew();
    while (true) {
      TerminateJobObject(box, 1);
      if (Inside(box) == 0) return true;
      if (time.ElapsedMilliseconds >= ms) return false;
      Thread.Sleep(5);
    }
  }

  static void Kill(string id, int ms) {
    Job job;
    lock (jobs) if (!jobs.TryGetValue(id, out job)) job = null;
    bool empty = false;
    if (job != null) {
      empty = Empty(job.Box, ms) && WaitForSingleObject(job.Process, 1000) == 0;
      if (empty) {
        lock (jobs) jobs.Remove(id);
        job.Watcher.Join();
        CloseHandle(job.Process);
        CloseHandle(job.Box);
      }
    }
    Say("killed " + id + " " + (empty ? 1 : 0));
  }

  /* An open handle to a process that still runs and is exactly the one that is meant, or zero when that one is gone */
  static IntPtr Hold(int pid, long made, uint more) {
    /* SYNCHRONIZE, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE */
    IntPtr process = OpenProcess(0x100000u | 0x1000u | 0x1u | more, false, pid);
    if (process == IntPtr.Zero) {
      Must(Marshal.GetLastWin32Error() == 87, "OpenProcess"); /* ERROR_INVALID_PARAMETER: nobody has that number */
      return IntPtr.Zero;
    }
    bool keep = false;
    try {
      keep = Made(process) == made && WaitForSingleObject(process, 0) != 0;
      return keep ? process : IntPtr.Zero;
    } finally { if (!keep) CloseHandle(process); }
  }
  static string Program(IntPtr process) {
    StringBuilder name = new StringBuilder(32768);
    int size = name.Capacity;
    Must(QueryFullProcessImageNameW(process, 0, name, ref size), "QueryFullProcessImageNameW");
    return name.ToString();
  }
  /* Through the handle, whoever may have the number later */
  static void End(IntPtr process, int ms) {
    bool asked = TerminateProcess(process, 1);
    int error = Marshal.GetLastWin32Error();
    if (WaitForSingleObject(process, (uint)ms) != 0) throw new Failure("TerminateProcess", asked ? 0 : error);
  }

  /* Stops the old helper where it is and keeps hold of it */
  static void Stop(Left left, int ms) {
    IntPtr self = GetCurrentProcess();
    left.Mine = left.Helper == GetCurrentProcessId() && left.HelperMade == Made(self);
    if (left.Mine) throw new Failure("Itself", 0); /* then its server is this one, and alive */
    IntPtr helper = Hold(left.Helper, left.HelperMade, 0x800u); /* PROCESS_SUSPEND_RESUME */
    if (helper == IntPtr.Zero) return;
    bool same = false;
    try { same = string.Equals(Program(helper), Program(self), StringComparison.OrdinalIgnoreCase); }
    finally { if (!same) CloseHandle(helper); }
    if (!same) throw new Failure("AnotherProgram", 0);
    left.Held = helper;
    int error = NtSuspendProcess(helper);
    if (error != 0) { /* it may be just about to end by itself */
      if (WaitForSingleObject(helper, (uint)ms) != 0) throw new Failure("NtSuspendProcess", error);
      return;
    }
    /* a name is known in one session only: a box of another one would just look gone */
    int here = 0, there = 0;
    Must(ProcessIdToSessionId(GetCurrentProcessId(), out here) && ProcessIdToSessionId(left.Helper, out there), "ProcessIdToSessionId");
    if (here != there) throw new Failure("AnotherSession", 0);
  }
  static IntPtr Find(string name) {
    /* JOB_OBJECT_QUERY, JOB_OBJECT_TERMINATE */
    IntPtr box = OpenJobObjectW(0x4u | 0x8u, false, name);
    Must(box != IntPtr.Zero || Marshal.GetLastWin32Error() == 2, "OpenJobObjectW"); /* ERROR_FILE_NOT_FOUND: there is none */
    return box;
  }
  static bool Sweep(Left left, int ms) {
    IntPtr box = Find(left.Name);
    if (box == IntPtr.Zero) return false;
    try { if (!Empty(box, ms)) throw new Failure("NotEmpty", 0); }
    finally { CloseHandle(box); }
    return true;
  }
  static void Gone(Left left, int ms) {
    System.Diagnostics.Stopwatch time = System.Diagnostics.Stopwatch.StartNew();
    while (Sweep(left, ms)) {
      if (time.ElapsedMilliseconds >= ms) throw new Failure("StillThere", 0); /* somebody else holds on to it, and could use it */
      Thread.Sleep(5);
    }
  }

  /* What goes wrong counts for that box, and keeps nothing else from being ended */
  static void Try(Left left, Action step) {
    if (left.Mine) return;
    try { step(); }
    catch (Exception e) {
      Failure failure = e as Failure;
      if (left.Problem == null) left.Problem = failure == null ? e.GetType().Name : failure.Message + "-" + failure.Code;
    }
  }
  static void Recover(string[] w) {
    int ms = int.Parse(w[2]);
    List<Left> all = new List<Left>();
    for (int i = 3; i < w.Length; i += 5) {
      Left left = new Left();
      left.Name = Text(w[i]);
      left.Helper = int.Parse(w[i + 1]); left.HelperMade = long.Parse(w[i + 2]);
      left.Child = int.Parse(w[i + 3]); left.ChildMade = long.Parse(w[i + 4]);
      all.Add(left);
    }
    all.ForEach(delegate(Left left) { Try(left, delegate { Stop(left, ms); }); });
    all.ForEach(delegate(Left left) { Try(left, delegate { Sweep(left, ms); }); });
    all.ForEach(delegate(Left left) { Try(left, delegate { if (left.Held != IntPtr.Zero) End(left.Held, ms); }); });
    string said = "recovered " + w[1];
    all.ForEach(delegate(Left left) {
      Try(left, delegate {
        IntPtr child = left.Child == 0 ? IntPtr.Zero : Hold(left.Child, left.ChildMade, 0);
        if (child == IntPtr.Zero) return;
        try { End(child, ms); } finally { CloseHandle(child); }
      });
      if (left.Held != IntPtr.Zero) CloseHandle(left.Held);
      Try(left, delegate { Gone(left, ms); });
      said += " " + (left.Problem ?? "ok");
    });
    Say(said);
  }
}
`;
/** The first line it reads is the class above. What goes wrong is told by name only. */
const BOOT = "$ErrorActionPreference = 'Stop'; $env:PSModulePath = $PSHOME + '\\Modules'; try { $in = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false)); "
  + 'Add-Type -TypeDefinition ($in.ReadLine()) -Language CSharp -IgnoreWarnings; [SlabJobs]::Run($in, [Console]::OpenStandardOutput()) } '
  + "catch { [Console]::Out.WriteLine('broken - ' + ($_.FullyQualifiedErrorId -replace '[^\\w.,-]', '')) }";
/** How it is called. The class goes to its stdin: a command line has no room for it. */
export const HELPER = { args: ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', BOOT], firstLine: `${JOB_SOURCE.trim().replace(/\s*\n\s*/g, ' ')}\n` };

/** Compiling takes about a second, on a busy machine more. */
const READY_MS = 30_000, ANSWER_MS = 15_000, TOO_SLOW = 'powershell is too slow';
/** step: what did not work, in words of this file. unsure: the program may have been started, and was not seen to end. */
export class JobError extends Error {
  constructor(step, unsure = false) { super(step); this.step = step; this.unsure = unsure; }
}
/** Resolves to undefined when it takes longer than that. */
async function within(ms, promise) {
  let timer; try { return await Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms); })]); } finally { clearTimeout(timer); }
}

let shared = null;
/** The one helper: { ready, listeners, send, hold, drop }. listeners: who hears about a job, by id; gets ['lost', id, why] when the helper is gone. */
function startHelper({ powershell, env }) {
  const child = spawn(powershell, HELPER.args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }), ready = Promise.withResolvers(), listeners = new Map(); let jobs = 0, rest = '';
  const helper = {
    ready: ready.promise, // { pid, started } once it is, else why it is not
    listeners, send: (...words) => { child.stdin.write(`${words.join(' ')}\n`); },
    /** Node waits for the helper while it has jobs, and not otherwise. */
    hold(by) { jobs += by; for (const part of [child, child.stdin, child.stdout]) part[jobs ? 'ref' : 'unref'](); },
    drop(why) {
      if (shared === helper) shared = null; // the next job gets a new one
      process.off('exit', end); child.kill(); ready.resolve(why); // with it goes every box it holds
      const all = [...listeners]; listeners.clear(); for (const [id, tell] of all) tell(['lost', id, why]);
    },
  };
  const end = () => { child.kill(); }; process.on('exit', end);
  child.on('error', (e) => helper.drop(`powershell ${e.code ?? 'error'}`)); child.on('exit', () => helper.drop('powershell ended')); child.stdin.on('error', () => {}); // it has ended, which is heard here already
  child.stdout.setEncoding('utf8').on('data', (text) => {
    const lines = (rest + text).split('\n'); rest = lines.pop();
    for (const line of lines) {
      const words = line.trim().split(' '); // trim also takes a byte order mark off
      if (words[0] === 'ready') ready.resolve({ pid: Number(words[1]), started: words[2] }); else if (words[0] === 'broken') helper.drop(`powershell ${words[2]?.slice(0, 100) || 'failed'}`); else listeners.get(words[1])?.(words);
    }
  });
  child.stdin.write(HELPER.firstLine);
  return helper;
}
/** The helper once it is ready, already held, and which process it is: { helper, self }. Fails with a JobError. */
async function getHelper(host) {
  const helper = (shared ??= startHelper(host)); helper.hold(1);
  const self = await within(READY_MS, helper.ready) ?? TOO_SLOW; if (typeof self !== 'string') return { helper, self };
  if (self === TOO_SLOW) helper.drop(self); helper.hold(-1); throw new JobError(self);
}

/** One end of a pipe for the program, under a name nobody can guess. Names can be listed, though: alone() is false when anybody else came by. */
async function openPipe(name) {
  const server = createServer(), first = Promise.withResolvers(); let seen = 0; server.maxConnections = 1;
  server.on('connection', (s) => { s.on('error', () => {}); if (++seen === 1) first.resolve(s); else s.destroy(); }); server.on('drop', () => { seen++; }); // an error: the other end is gone, which its exit tells
  await new Promise((resolve, reject) => { server.once('error', reject).listen(name, resolve); });
  return { name, server, socket: first.promise, alone: () => seen === 1 };
}

/** One argument, written so that a program on Windows (CommandLineToArgvW) reads back the same. */
export const quoteArg = (arg) => (arg && !/[\s"]/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`);
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

/**
 * Starts a program, by its full path, in a box of its own. host: { powershell, env } for the helper. prepare({ jobName, helperPid, helperStart }) is called before there is
 * a box, with what recoverJobs needs to find it again; nothing is started when it throws. stopped() is asked right before it starts. Fails with a JobError. Resolves to
 *   pid, started            started: when Windows made the process, exactly (FILETIME). No other one ever has the same number and time.
 *   stdin, stdout, stderr
 *   exited, closed          the exit code, once the program itself is over (what it started may go on), and once all output has been read as well
 *   end()                   ends everything in the box; true once the box was seen empty
 */
export async function startJob(host, command, args, { cwd, env, endMs, prepare, stopped = () => false }) {
  const variables = Object.entries(env).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1)), line = [`"${command}"`, ...args.map(quoteArg)].join(' ');
  if ([command, cwd, line, ...variables.flat()].some((s) => s.includes('\0'))) throw new JobError('a zero in an argument');
  const { helper, self } = await getHelper(host), id = randomUUID(), jobName = `Local\\slab-check-job-${id}`, pipes = [], spawned = Promise.withResolvers(), exit = Promise.withResolvers(), killed = Promise.withResolvers(); let asked = false, ending;
  const end = () => (ending ??= (async () => {
    helper.send('kill', id, endMs); const empty = await within(endMs + 2000, killed.promise) === true;
    helper.listeners.delete(id); exit.resolve(null); helper.hold(-1); // null: in case it was never told
    if (!empty) for (const p of pipes) p.socket.then((s) => s.destroy());
    return empty;
  })());
  try {
    for (const name of ['in', 'out', 'err']) pipes.push(await openPipe(`\\\\.\\pipe\\sc-${process.pid}-${id}-${name}`));
    if (stopped()) throw new JobError('stopped');
    helper.listeners.set(id, (words) => {
      if (['spawned', 'failed', 'lost'].includes(words[0])) spawned.resolve(words);
      if (words[0] === 'exit') exit.resolve(Number(words[2])); if (words[0] === 'killed') killed.resolve(words[2] === '1');
      if (words[0] === 'lost') { exit.resolve(null); killed.resolve(false); } // Windows ends the box now, but nobody can see it empty
    });
    prepare({ jobName, helperPid: self.pid, helperStart: self.started });
    asked = true; helper.send('spawn', id, ...[jobName, command, line, cwd, variables.map(([k, v]) => `${k}=${v}\0`).join(''), ...pipes.map((p) => p.name)].map(base64));
    const answer = await within(ANSWER_MS, spawned.promise); if (!answer) helper.drop(TOO_SLOW);
    if (answer?.[0] === 'failed') { asked = false; throw new JobError(`${answer[2]} ${answer[3]}`); }
    if (answer?.[0] !== 'spawned') throw new JobError(answer?.[2] ?? TOO_SLOW);
    const sockets = await within(ANSWER_MS, Promise.all(pipes.map((p) => p.socket))); if (!sockets || !pipes.every((p) => p.alone())) throw new JobError('somebody else at the pipes');
    for (const { server } of pipes) server.close();
    const [stdin, stdout, stderr] = sockets, over = (s) => new Promise((resolve) => { if (s.destroyed) resolve(); else s.once('close', resolve); });
    stdin.on('finish', () => stdin.destroy()).resume(); // a pipe has no half that could be closed: all of it goes once everything is written
    return { pid: Number(answer[2]), started: answer[3], stdin, stdout, stderr, end, exited: exit.promise, closed: Promise.all([exit.promise, over(stdout), over(stderr)]).then(([code]) => code) };
  } catch (e) {
    let sure = true; if (asked) sure = await end(); else { helper.listeners.delete(id); helper.hold(-1); }
    for (const { server, socket } of pipes) { server.close(); socket.then((s) => s.destroy()); }
    throw new JobError(e instanceof JobError ? e.step : `preparing it ${e.code ?? 'error'}`, !sure);
  }
}

/**
 * Ends what is left of the boxes of dead servers, all in one go since several can have the same helper. boxes: what prepare got for each, and childPid and childStart where
 * they are known. Resolves to one word for each: "ok" once nothing of it is left, anything else when that is not certain. Fails with a JobError.
 */
export async function recoverJobs(host, boxes, endMs) {
  const { helper } = await getHelper(host), id = randomUUID(), told = Promise.withResolvers();
  try {
    helper.listeners.set(id, told.resolve); helper.send('recover', id, endMs, ...boxes.flatMap((b) => [base64(b.jobName), b.helperPid, b.helperStart, b.childPid ?? 0, b.childStart ?? 0]));
    const [event, , ...words] = await within(2000 + 6 * endMs * boxes.length, told.promise) ?? [];
    if (event !== 'recovered' || words.length !== boxes.length) throw new JobError(event === 'lost' ? words[0] : TOO_SLOW); return words;
  } finally { helper.listeners.delete(id); helper.hold(-1); }
}
