-- Ostinato.app: starts Ostinato without a Terminal window. Built by tools/make-app.sh, which
-- fills in the folder below. It runs "Start Ostinato.command" in the background (messages go
-- to ~/Library/Logs/Ostinato.log), stays in the Dock while Ostinato runs, and stops it on Quit.

property repo : "@REPO@"
property launcher : ""
property logFile : ""

on envPrefix()
	-- Passed on for testing: open --env MKXL_PORT=8770 Ostinato.app
	set s to ""
	repeat with v in {"MKXL_PORT", "MKXL_NO_BROWSER", "MKXL_DATA"}
		set x to system attribute (v as text)
		if x is not "" then set s to s & v & "=" & quoted form of x & " "
	end repeat
	return s
end envPrefix

on portOf()
	set p to system attribute "MKXL_PORT"
	if p is "" then return "8765"
	return p
end portOf

on alive()
	if launcher is "" then return false
	try
		do shell script "kill -0 " & launcher
		return true
	on error
		return false
	end try
end alive

on designing()
	try
		do shell script "pgrep -f '[c]laude -p --output-format stream-json'"
		return true
	on error
		return false
	end try
end designing

on logTail()
	try
		return do shell script "tail -n 6 " & quoted form of logFile
	on error
		return ""
	end try
end logTail

on run
	set logFile to (POSIX path of (path to library folder from user domain)) & "Logs/Ostinato.log"
	try
		do shell script "test -x " & quoted form of (repo & "/Start Ostinato.command")
	on error
		display alert "Ostinato's folder wasn't found" message "This app starts Ostinato from " & repo & ". If the folder has moved, run tools/make-app.sh there to make the app again." as critical
		quit
		return
	end try
	set launcher to do shell script "cd " & quoted form of repo & " && " & envPrefix() & "exec ./'Start Ostinato.command' > " & quoted form of logFile & " 2>&1 & echo $!"
	if designing() then display notification "Waiting for the AI to finish a sound before restarting." with title "Ostinato"
end run

-- A click on the Dock icon while it runs: show the page again.
on reopen
	set u to "http://localhost:" & portOf() & "/"
	try
		do shell script "lsof -iTCP:" & portOf() & " -sTCP:LISTEN >/dev/null && (open -a 'Google Chrome' " & u & " 2>/dev/null || open -a 'Microsoft Edge' " & u & " 2>/dev/null || open " & u & ")"
	end try
end reopen

on idle
	if launcher is not "" and not alive() then
		set launcher to ""
		display alert "Ostinato stopped" message logTail() & return & return & "All its messages: " & logFile
		quit
	end if
	return 2
end idle

on quit
	if alive() then
		if designing() then
			set a to display dialog "The AI is designing a sound right now. Stop Ostinato anyway?" buttons {"Keep running", "Stop"} default button "Keep running" with icon caution
			if button returned of a is "Keep running" then return
		end if
		-- The start script stops the server when it's told to end.
		try
			do shell script "kill -TERM " & launcher & "; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do kill -0 " & launcher & " 2>/dev/null || break; sleep 0.25; done"
		end try
	end if
	set launcher to ""
	continue quit
end quit
