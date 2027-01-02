#if NET10_0_OR_GREATER // once is enough: what differs is the app's framework, not this process's
using System.Diagnostics;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.CompilerServices;
using Xunit;

namespace Agnt.AppHelper.Tests;

/// <summary>Packs the package and keeps it in a folder that serves as the feed.</summary>
public sealed class PackedFeed : IAsyncLifetime
{
    public const string Version = "0.0.0-test";
    public string Root { get; } = Directory.CreateTempSubdirectory("agnt-package-").FullName;

    public async ValueTask InitializeAsync()
    {
        await Dotnet(Root, "pack", Path.Combine(Source(), "..", "Agnt.AppHelper"), "-c", "Release", "-o", Path.Combine(Root, "feed"), "--artifacts-path", Path.Combine(Root, "build"), "-p:Version=" + Version);
        // Packages go to a folder of the test's own; those this machine has are only read.
        var has = Environment.GetEnvironmentVariable("NUGET_PACKAGES") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
        File.WriteAllText(Path.Combine(Root, "nuget.config"), $"""
            <configuration>
              <config><add key="globalPackagesFolder" value="packages" /></config>
              <fallbackPackageFolders><clear />{(Directory.Exists(has) ? $"""<add key="machine" value="{has}" />""" : "")}</fallbackPackageFolders>
              <packageSources><clear /><add key="feed" value="feed" /><add key="nuget.org" value="https://api.nuget.org/v3/index.json" /></packageSources>
            </configuration>
            """);
    }

    public ValueTask DisposeAsync() { Directory.Delete(Root, recursive: true); return ValueTask.CompletedTask; }

    private static string Source([CallerFilePath] string path = "") => Path.GetDirectoryName(path)!;

    public static async Task<string> Dotnet(string directory, params string[] arguments) => await Run(directory, null, "dotnet", [.. arguments, "-nr:false", "-p:UseSharedCompilation=false", "-v:m"]);

    public static async Task<string> Run(string directory, string? mocks, string program, params string[] arguments)
    {
        var start = new ProcessStartInfo(program, arguments) { WorkingDirectory = directory, RedirectStandardOutput = true, RedirectStandardError = true };
        // What the test run's own MSBuild has set is not for this one.
        foreach (var name in start.Environment.Keys.Where(k => k.StartsWith("MSBUILD", StringComparison.OrdinalIgnoreCase)).ToList()) start.Environment.Remove(name);
        start.Environment["AGNT_SERVICE_MOCKS"] = mocks;
        using var process = Process.Start(start)!;
        var (output, errors) = (process.StandardOutput.ReadToEndAsync(), process.StandardError.ReadToEndAsync());
        await process.WaitForExitAsync().WaitAsync(TimeSpan.FromMinutes(5));
        Assert.True(process.ExitCode == 0, $"{program} {string.Join(' ', arguments)}\n{await output}\n{await errors}");
        return await output;
    }
}

/// <summary>The package as an app gets it: from a .nupkg, in an app that has nothing else of agnt's.</summary>
public sealed class PackageTests(PackedFeed feed) : IClassFixture<PackedFeed>
{
    private const string Shop = """
        using Microsoft.Extensions.DependencyInjection;
        public interface IGreeter { string Greet(); }
        public class Greeter : IGreeter { public string Greet() => "real"; }
        public static class Shop
        {
            public static string Greet()
            {
                var services = new ServiceCollection();
                services.AddSingleton<IGreeter, Greeter>();
                services.UseAgntMocks();
                using var provider = services.BuildServiceProvider();
                return provider.GetRequiredService<IGreeter>().Greet();
            }
        }
        """;

    private static string Project(string framework, string more) => $"""
        <Project Sdk="Microsoft.NET.Sdk">
          <PropertyGroup>
            <TargetFramework>{framework}</TargetFramework>
            <ImplicitUsings>enable</ImplicitUsings>
            <CheckEolTargetFramework>false</CheckEolTargetFramework>
          </PropertyGroup>
          <ItemGroup>{more}</ItemGroup>
        </Project>
        """;

    private const string Packages = $"""
        <PackageReference Include="Agnt.AppHelper" Version="{PackedFeed.Version}" />
        <PackageReference Include="Microsoft.Extensions.DependencyInjection" Version="8.0.1" />
        """;

    /// <summary>An empty app; with a library, only that has the package and makes the call.</summary>
    private string NewApp(string framework, bool library)
    {
        var root = Directory.CreateDirectory(Path.Combine(feed.Root, $"{framework}-{library}-{Guid.NewGuid():N}"[..20])).FullName;
        var app = Directory.CreateDirectory(Path.Combine(root, "App")).FullName;
        File.WriteAllText(Path.Combine(app, "Program.cs"), "Console.WriteLine(Shop.Greet());");
        File.WriteAllText(Path.Combine(app, "App.csproj"), Project(framework, library ? """<ProjectReference Include="../Lib/Lib.csproj" />""" : Packages)
            .Replace("<PropertyGroup>", "<PropertyGroup><OutputType>Exe</OutputType>"));
        var calls = library ? Directory.CreateDirectory(Path.Combine(root, "Lib")).FullName : app;
        File.WriteAllText(Path.Combine(calls, "Shop.cs"), Shop);
        if (library) File.WriteAllText(Path.Combine(calls, "Lib.csproj"), Project(framework, Packages));
        return app;
    }

    private static string Output(string app, string configuration, string framework) => Path.Combine(app, "bin", configuration, framework);

    private static async Task<string> RunMocked(string output)
    {
        using var agnt = new AgntStandIn();
        var run = PackedFeed.Run(output, agnt.Variable, "dotnet", "App.dll");
        var accept = agnt.Accept(new { op = "answer", service = "IGreeter", member = "Greet", responses = new[] { new { value = "mock" } } });
        await await Task.WhenAny(accept, run); // an app that ends without dialling has failed or is not mocked
        return (await run).Trim();
    }

    /// <summary>Everything in the output that names the package: the file, entries in a deps.json, references of an assembly.</summary>
    private static List<string> Traces(string output)
    {
        var traces = Directory.GetFiles(output, "*", SearchOption.AllDirectories).Where(f => Path.GetFileName(f).Contains("Agnt")).Select(f => "file " + Path.GetFileName(f)).ToList();
        if (File.ReadAllText(Path.Combine(output, "App.deps.json")).Contains("Agnt")) traces.Add("App.deps.json");
        foreach (var name in new[] { "App.dll", "Lib.dll" }.Where(n => File.Exists(Path.Combine(output, n))))
        {
            using var file = new PEReader(File.OpenRead(Path.Combine(output, name)));
            var metadata = file.GetMetadataReader();
            if (metadata.AssemblyReferences.Any(r => metadata.GetString(metadata.GetAssemblyReference(r).Name).Contains("Agnt"))) traces.Add("reference in " + name);
        }
        return traces;
    }

    [Theory]
    [InlineData("net8.0", false)]
    [InlineData("net10.0", false)]
    [InlineData("net10.0", true)]
    public async Task A_debug_build_is_mocked_and_a_release_build_holds_nothing_of_it(string framework, bool library)
    {
        var app = NewApp(framework, library);
        await PackedFeed.Dotnet(app, "build", "-c", "Debug");
        var debug = Output(app, "Debug", framework);
        Assert.Equal("mock", await RunMocked(debug));
        Assert.Equal(["App.deps.json", "file Agnt.AppHelper.dll", library ? "reference in Lib.dll" : "reference in App.dll"], Traces(debug).Order()); // so they can be found

        await PackedFeed.Dotnet(app, "publish", "-c", "Release"); // after the debug build, as in Visual Studio: one restore for both
        foreach (var release in new[] { Output(app, "Release", framework), Path.Combine(Output(app, "Release", framework), "publish") })
        {
            Assert.Empty(Traces(release));
            using var agnt = new AgntStandIn();
            Assert.Equal("real", (await PackedFeed.Run(release, agnt.Variable, "dotnet", "App.dll")).Trim());
            Assert.False(agnt.Dialled);
        }
    }

    /// <summary>The DEBUG symbol decides for the compiler, so it has to decide for the file, whatever the configuration is called.</summary>
    [Fact]
    public async Task A_release_build_that_defines_DEBUG_keeps_the_assembly_its_call_needs()
    {
        var app = NewApp("net10.0", library: false);
        await PackedFeed.Dotnet(app, "build", "-c", "Release", "-p:DefineConstants=DEBUG",
            // What PublishTrimmed turns off, in debug builds too. The mocks have to work without them.
            "-p:JsonSerializerIsReflectionEnabledByDefault=false", "-p:NullabilityInfoContextSupport=false");
        Assert.Equal("mock", await RunMocked(Output(app, "Release", "net10.0")));
    }
}
#endif
