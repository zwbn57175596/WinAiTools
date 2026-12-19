// Finds the Windows Terminal tab a session runs in. Tabs have no usable name: Ubuntu's profile ignores
// the titles programs set. But a program can show its progress in its own tab, and UI Automation reads the
// value back. So: write a number nobody else shows to the session's terminal and look for the tab with it.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const TIMEOUT = 15_000; // longer than the script ever takes: killing it would leave the mark behind

// Passed as an argument, so it must not contain double quotes.
const script = (tty) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$isTerminal = New-Object Windows.Automation.PropertyCondition -ArgumentList $element::ClassNameProperty, 'CASCADIA_HOSTING_WINDOW_CLASS'
$isRing = New-Object Windows.Automation.PropertyCondition -ArgumentList $element::AutomationIdProperty, 'HeaderProgressRing'
function Get-Ring {
  foreach ($window in $element::RootElement.FindAll($scope::Children, $isTerminal)) {
    foreach ($ring in $window.FindAll($scope::Descendants, $isRing)) {
      $range = $null
      if ($ring.TryGetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern, [ref]$range)) {
        [pscustomobject]@{ Window = $window; Ring = $ring; Value = $range.Current.Value }
      }
    }
  }
}
function Set-Mark($state, $value) {
  & wsl.exe --exec /bin/sh -c ('printf ''\\033]9;4;{0};{1}\\007'' > /dev/pts/${tty}' -f $state, $value)
}
$taken = @(Get-Ring | ForEach-Object { $_.Value })
$mark = 1..99 | Where-Object { $taken -notcontains $_ } | Get-Random
try {
  Set-Mark 1 $mark
  $clock = [Diagnostics.Stopwatch]::StartNew()
  do {
    $found = Get-Ring | Where-Object { $_.Value -eq $mark } | Select-Object -First 1
    if (-not $found) { Start-Sleep -Milliseconds 20 }
  } until ($found -or $clock.ElapsedMilliseconds -gt 2000)
  if ($found) {
    $tab = $found.Ring
    while ($tab.Current.ControlType -ne [Windows.Automation.ControlType]::TabItem) {
      $tab = [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($tab)
    }
    $item = $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    if (-not $item.Current.IsSelected) { $item.Select() } # selecting it again would move the keyboard to the tab bar
    $found.Window.Current.NativeWindowHandle
  }
} finally {
  Set-Mark 0 0
}
`;

const run = (file, args) => promisify(execFile)(file, args, { timeout: TIMEOUT, windowsHide: true });

/** Switches to the tab whose terminal is /dev/pts/<tty>. Resolves to its window, or 0 if there is no such tab. */
async function selectTab(tty, exec = run) {
  if (!Number.isInteger(tty) || tty < 0) throw new TypeError("not a terminal number");
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script(tty)]);
  return Number(stdout.match(/^\d+(?=\s*$)/m)?.[0] ?? 0);
}

module.exports = { selectTab };
