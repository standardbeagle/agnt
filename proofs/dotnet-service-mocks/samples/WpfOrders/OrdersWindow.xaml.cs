using System.Windows;
using Orders;

namespace WpfOrders;

public partial class OrdersWindow : Window
{
    private readonly OrdersView _view;

    internal OrdersWindow(OrdersView view)
    {
        InitializeComponent();
        _view = view;
        ContentRendered += (_, _) => Console.WriteLine("shown");
    }

    private async void OnLoad(object sender, RoutedEventArgs e) => await _view.Load((text, found) =>
    {
        status.Text = text;
        orders.ItemsSource = found.Select(o => $"{o.Id}  {o.Customer}  {o.Total}").ToList();
        Console.WriteLine("status: " + text);
    });
}
