using System.Windows;

namespace WpfEntry;

public partial class EntryWindow
{
    // The fault a replay has to find: the app forgets the express box.
    private readonly bool _broken = Environment.GetEnvironmentVariable("ENTRY_BROKEN") == "1";

    public EntryWindow()
    {
        InitializeComponent();
        DataContext = new { Total = 12.5m }; // the window asks for "Totl"
    }

    private void OnSave(object sender, RoutedEventArgs e) => status.Text = $"Saved {customer.Text}{(express.IsChecked == true && !_broken ? ", express" : "")}";
    private void OnFail(object sender, RoutedEventArgs e) => throw new InvalidOperationException("the price list is missing");
}
