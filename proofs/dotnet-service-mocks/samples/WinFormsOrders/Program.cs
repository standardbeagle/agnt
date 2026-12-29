using Microsoft.Extensions.DependencyInjection;
using Orders;

namespace WinFormsOrders;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        // No generic host: a service collection of its own, as many WinForms apps have.
        var services = new ServiceCollection();
        services.AddSingleton<IOrderService, OrderService>();
        services.AddTransient<OrdersView>();
        services.AddTransient<OrdersForm>();
        services.UseAgntMocks();
        using var app = services.BuildServiceProvider();
        Application.Run(app.GetRequiredService<OrdersForm>());
    }
}

internal sealed class OrdersForm : Form
{
    public OrdersForm(OrdersView view)
    {
        (Text, Width, Height) = ("Orders (WinForms)", 520, 320);
        var load = new Button { Name = "load", Text = "Load", Dock = DockStyle.Top, Height = 36 };
        var status = new Label { Name = "status", Text = "Press Load", Dock = DockStyle.Top, Height = 32 };
        var list = new ListBox { Name = "orders", Dock = DockStyle.Fill };
        Controls.AddRange([list, status, load]);
        // The proof's test waits for these lines, then looks at the window itself.
        Shown += (_, _) => Console.WriteLine("shown");
        load.Click += async (_, _) => await view.Load((text, orders) =>
        {
            status.Text = text;
            list.DataSource = orders.Select(o => $"{o.Id}  {o.Customer}  {o.Total}").ToList();
            Console.WriteLine("status: " + text);
        });
    }
}
