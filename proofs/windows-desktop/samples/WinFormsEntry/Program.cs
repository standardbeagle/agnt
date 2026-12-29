namespace WinFormsEntry;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new EntryForm());
    }
}

internal sealed class EntryForm : Form
{
    public EntryForm()
    {
        (Text, Width, Height, StartPosition) = ("Entry (WinForms)", 420, 330, FormStartPosition.CenterScreen);
        var customer = new TextBox { Name = "customer", Left = 20, Top = 20, Width = 200 };
        var password = new TextBox { Name = "password", Left = 20, Top = 55, Width = 200, UseSystemPasswordChar = true };
        var express = new CheckBox { Name = "express", Text = "Express", Left = 20, Top = 90 };
        var save = new Button { Name = "save", Text = "Save", Left = 20, Top = 125, Height = 32 };
        var fail = new Button { Name = "fail", Text = "Fail", Left = 110, Top = 125, Height = 32 };
        var status = new Label { Name = "status", Text = "Ready", Left = 20, Top = 170, Width = 360 };
        Controls.AddRange([customer, password, express, save, fail, status]);
        // The fault a replay has to find: the app forgets the express box.
        var broken = Environment.GetEnvironmentVariable("ENTRY_BROKEN") == "1";
        save.Click += (_, _) => status.Text = $"Saved {customer.Text}{(express.Checked && !broken ? ", express" : "")}";
        fail.Click += (_, _) => throw new InvalidOperationException("the price list is missing");
    }
}
