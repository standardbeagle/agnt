#!/usr/bin/env bash
# Which ways of starting an app let a startup hook reach it. dotnet/sdk#56467:
# dotnet watch puts its own hook in place of the one it was given.
# usage: dotnet-watch.sh run|watch|watch-no-hot-reload|watch-e <new empty folder>
set -euo pipefail
way=$1; mkdir -p "$2"; cd "$2"
mkdir hook app
cat > hook/hook.csproj <<'X'
<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>
X
cat > hook/S.cs <<'X'
internal class StartupHook { public static void Initialize() => System.AppContext.SetData("hooked", "yes"); }
X
cat > app/app.csproj <<'X'
<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup></Project>
X
echo 'System.Console.WriteLine("app started, hooked=" + (System.AppContext.GetData("hooked") ?? "no"));' > app/P.cs
dotnet build hook -v q --nologo
hook=$PWD/hook/bin/Debug/net8.0/hook.dll
dotnet --version
case $way in
  run) DOTNET_STARTUP_HOOKS=$hook dotnet run --project app > out.txt 2>&1 ;;
  watch) DOTNET_STARTUP_HOOKS=$hook timeout -k 2 40 dotnet watch --non-interactive --project app run < /dev/null > out.txt 2>&1 || true ;;
  watch-no-hot-reload) DOTNET_STARTUP_HOOKS=$hook timeout -k 2 40 dotnet watch --non-interactive --no-hot-reload --project app run < /dev/null > out.txt 2>&1 || true ;;
  watch-e) timeout -k 2 40 dotnet watch --non-interactive --project app -e "DOTNET_STARTUP_HOOKS=$hook" run < /dev/null > out.txt 2>&1 || true ;;
esac
grep 'app started' out.txt || { cat out.txt; exit 1; }
