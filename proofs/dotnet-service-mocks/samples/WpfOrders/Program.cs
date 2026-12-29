using System.Windows;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Orders;

namespace WpfOrders;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Services.AddScoped<IOrderService, OrderService>();
        builder.Services.AddScoped<OrdersView>();
        builder.Services.AddScoped(sp => new OrdersWindow(sp.GetRequiredService<OrdersView>()));
        builder.Services.UseAgntMocks();
        using var host = builder.Build();
        using var scope = host.Services.CreateScope(); // one scope per window
        new Application().Run(scope.ServiceProvider.GetRequiredService<OrdersWindow>());
    }
}
