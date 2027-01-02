DRIFT, A LANGUAGE FOR CHESS ENGINES
https://github.com/Calombo23/drift

WINDOWS
  Everything you need is in this folder. There is nothing to install.
  1. Unzip it somewhere it can stay, such as your Documents.
  2. Double-click "Start here". A black window opens.
  3. Type this and press Enter:

       drift build engine.drift

     A few seconds later there is a new file, engine.exe: a strong chess
     engine. Add it to a free chess app such as En Croissant or Cute Chess.

  Windows may warn you, because these files are not signed.

LINUX
  Install gcc first, for example: sudo apt install gcc
  Then, in this folder:

       chmod +x drift
       ./drift build engine.drift

WRITE YOUR OWN
  Start from small.drift, a complete engine in about 50 lines. Copy it, change
  something, and build it. Keep your files in this folder, next to the
  libraries (chess.drift, uci.drift and the others).

  drift build my.drift              make a program
  drift run my.drift                make it and run it
  drift check my.drift              only look for mistakes, at once
  drift test my.drift               run the tests in it
  drift build my.drift --check      find mistakes while it runs (slower)
  drift match new.drift old.drift --threads 2
                                    is the new one really better?

  See mistakes while you type: install the free editor VS Code, open its
  Extensions view, click the "..." menu, choose "Install from VSIX" and pick
  drift-vscode.vsix from this folder. Then open this folder in VS Code.

  Never written code? Do the lesson in your browser first. The link is at the
  address above, and so is the full guide.

LICENCES
  Drift is free under the MIT licence. The folder "licences" has it, and those
  of the free programs that come with it.
