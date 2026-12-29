#!/usr/bin/env bash
# Which ways of starting an app let a startup hook reach it. dotnet/sdk#56467:
# dotnet watch puts its own hook in place of the one it was given.
# usage: dotnet-watch.sh run|watch|watch-no-hot-reload|watch-e|two-builds|two-builds-own-name|no-package-own-name <new empty folder>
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

# An app that has the package may have another build of the same assembly.
case $way in two-builds*|no-package*)
  mkdir -p agnt/helper package loader
  assembly='<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><AssemblyName>helper</AssemblyName><Version>VERSION</Version></PropertyGroup></Project>'
  cp hook/S.cs agnt/helper/
  for v in agnt/helper:2.0.0 package:1.0.0; do echo "${assembly/VERSION/${v#*:}}" > "${v%:*}/helper.csproj"; done
  source='public static class Helper { public static void Start(string who) => System.AppContext.SetData("hooked", who + " got VERSION"); }'
  echo "${source/VERSION/agnt\'s copy}" > agnt/helper/H.cs
  echo "${source/VERSION/the app\'s copy}" > package/H.cs
  cp hook/S.cs package/
  dotnet build agnt/helper -v q --nologo; dotnet build package -v q --nologo
  hook=$PWD/agnt/helper/bin/Debug/net8.0/helper.dll
  if [[ $way != no-package* ]]; then
    dotnet add app reference package/helper.csproj
    echo 'if (args.Length > 9) Helper.Start("app");' >> app/P.cs
  fi
esac
case $way in *own-name) # a hook with a name of its own looks for the helper, the app's copy first
  echo '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>' > loader/loader.csproj
  cat > loader/L.cs <<'X'
using System; using System.IO; using System.Reflection; using System.Runtime.Loader;
internal class StartupHook
{
    public static void Initialize()
    {
        try
        {
            Assembly helper;
            try { helper = Assembly.Load("helper"); }
            catch (FileNotFoundException) { helper = AssemblyLoadContext.Default.LoadFromAssemblyPath(Environment.GetEnvironmentVariable("HELPER")!); }
            helper.GetType("Helper")!.GetMethod("Start")!.Invoke(null, new object[] { "hook" });
        }
        catch (Exception e) { Console.Error.WriteLine("helper off: " + e.Message); }
    }
}
X
  dotnet build loader -v q --nologo
  export HELPER=$hook; hook=$PWD/loader/bin/Debug/net8.0/loader.dll ;;
esac
dotnet --version
case $way in
  run|two-builds-own-name|no-package-own-name) DOTNET_STARTUP_HOOKS=$hook dotnet run --project app > out.txt 2>&1 ;;
  two-builds) # only looked at: does the app start at all?
    dotnet build app -v q --nologo
    DOTNET_STARTUP_HOOKS=$hook dotnet app/bin/Debug/net10.0/app.dll > out.txt 2>&1 || echo "the app did not start, exit $?"
    head -12 out.txt; exit 0 ;;
  watch) DOTNET_STARTUP_HOOKS=$hook timeout -k 2 40 dotnet watch --non-interactive --project app run < /dev/null > out.txt 2>&1 || true ;;
  watch-no-hot-reload) DOTNET_STARTUP_HOOKS=$hook timeout -k 2 40 dotnet watch --non-interactive --no-hot-reload --project app run < /dev/null > out.txt 2>&1 || true ;;
  watch-e) timeout -k 2 40 dotnet watch --non-interactive --project app -e "DOTNET_STARTUP_HOOKS=$hook" run < /dev/null > out.txt 2>&1 || true ;;
esac
grep 'app started' out.txt || { cat out.txt; exit 1; }
