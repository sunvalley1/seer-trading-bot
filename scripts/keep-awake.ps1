<#
  .SYNOPSIS
  Keeps Windows from sleeping while a cycle runs, and lets go the moment it ends.

  .DESCRIPTION
  A pass takes no keyboard or mouse input, so Windows' idle timer sleeps the laptop underneath it however busy the
  CPU is: on 21 September it slept at 21:48 and killed Fable's Gnosis pass and Astra's Optimism pass mid-run, which
  costs the model's usage as well as the pass. src/cycle.ts starts this helper detached when it is about to run a
  pass, and it holds the system-required request until that process exits - so nothing keeps the machine awake when
  no pass is running. The screen is left alone; only sleep is held off.

  Started by src/cycle.ts, not by hand.
#>
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [int]$MaxHours = 6
)

Add-Type -Namespace Win32 -Name Power -MemberDefinition '
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);'

# Decimal on purpose: Windows PowerShell 5.1 reads the hex literal 0x80000000 as a negative Int32, which will not cast
# to UInt32. Written in hex from 21 September, that assignment failed, the call below threw, and this helper held
# nothing at all until it was fixed in November 2026: it only waited for its parent.
$ES_CONTINUOUS = [uint32]2147483648 # 0x80000000
$ES_SYSTEM_REQUIRED = [uint32]1 # 0x00000001

if ([Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) -eq 0) {
  exit 1
}
try {
  # never outlive the task's own limit (six hours since 4 November; cycle.ts passes it): a helper left holding this
  # would keep the laptop up all night, and one that let go at three hours would let it sleep under a long pass.
  # Wait-Process takes at most 32767 seconds (about nine hours) and refuses more outright, which would let go at once.
  Wait-Process -Id $ParentPid -Timeout ([Math]::Min($MaxHours * 3600, 32767)) -ErrorAction SilentlyContinue
} finally {
  [void][Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS)
}
