namespace Orders;

internal sealed record Order(int Id, string Customer, decimal Total);

internal interface IOrderService
{
    Task<IReadOnlyList<Order>> GetOrdersAsync(CancellationToken cancel);
}

/// <summary>The real service: in an app, a database or a web API.</summary>
internal sealed class OrderService : IOrderService
{
    public Task<IReadOnlyList<Order>> GetOrdersAsync(CancellationToken cancel) =>
        Task.FromResult<IReadOnlyList<Order>>([new(1, "Ada", 12.50m), new(2, "Bo", 80m), new(3, "Cy", 4.99m)]);
}

/// <summary>What the window shows. Both samples use it, so that only the window differs.</summary>
internal sealed class OrdersView(IOrderService orders)
{
    public async Task Load(Action<string, IReadOnlyList<Order>> show)
    {
        show("Loading...", []);
        try
        {
            var found = await orders.GetOrdersAsync(CancellationToken.None);
            show(found.Count == 0 ? "No orders yet" : $"{found.Count} orders", found);
        }
        catch (Exception e)
        {
            show("Could not load the orders: " + e.Message, []);
        }
    }
}
