# Asks Windows what the built-in guest account may do with each file, as the "Effective Access" tab does. Only reads permissions.
# Without files, it says which account that is. Get-Acl is not used: it cannot be loaded if PowerShell 7 started the tests.
$ErrorActionPreference = 'Stop' # an error must not look like an answer
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Access {
  [StructLayout(LayoutKind.Sequential)] struct Request { public uint Wanted; public IntPtr Self, Types; public uint Count; public IntPtr Optional; }
  [StructLayout(LayoutKind.Sequential)] struct Reply { public uint Count; public IntPtr Granted, Audit, Error; }
  [DllImport("authz.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool AuthzInitializeResourceManager(uint flags, IntPtr a, IntPtr b, IntPtr c, string name, out IntPtr manager);
  [DllImport("authz.dll", SetLastError = true)] static extern bool AuthzInitializeContextFromSid(uint flags, byte[] sid, IntPtr manager, IntPtr expires, long id, IntPtr more, out IntPtr context);
  [DllImport("authz.dll", SetLastError = true)] static extern bool AuthzAccessCheck(uint flags, IntPtr context, ref Request request, IntPtr audit, byte[] descriptor, IntPtr more, uint count, ref Reply reply, IntPtr results);
  public static uint Of(byte[] sid, byte[] descriptor) {
    IntPtr manager, context;
    if (!AuthzInitializeResourceManager(1, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, "test", out manager)) throw new System.ComponentModel.Win32Exception();
    if (!AuthzInitializeContextFromSid(0, sid, manager, IntPtr.Zero, 0, IntPtr.Zero, out context)) throw new System.ComponentModel.Win32Exception();
    var request = new Request { Wanted = 0x02000000 }; // everything that is allowed
    var reply = new Reply { Count = 1, Granted = Marshal.AllocHGlobal(4), Audit = Marshal.AllocHGlobal(4), Error = Marshal.AllocHGlobal(4) };
    if (!AuthzAccessCheck(0, context, ref request, IntPtr.Zero, descriptor, IntPtr.Zero, 0, ref reply, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    return (uint)Marshal.ReadInt32(reply.Granted);
  }
}
'@
$guest = Get-CimInstance Win32_UserAccount -Filter 'LocalAccount = TRUE' | Where-Object { $_.SID -like '*-501' }
if (!$args) { $guest.SID; exit }
$sid = New-Object System.Security.Principal.SecurityIdentifier $guest.SID
$bytes = New-Object byte[] $sid.BinaryLength
$sid.GetBinaryForm($bytes, 0)
foreach ($file in $args) {
  $can = [Access]::Of($bytes, [System.IO.File]::GetAccessControl($file).GetSecurityDescriptorBinaryForm())
  if ($can -band 1) { 'read' } elseif ($can) { "0x{0:x}" -f $can } else { 'nothing' }
}
