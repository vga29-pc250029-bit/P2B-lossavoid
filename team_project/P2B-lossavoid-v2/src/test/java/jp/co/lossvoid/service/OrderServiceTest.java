package jp.co.lossvoid.service;

import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import jp.co.lossvoid.form.OrderItemRequest;
import jp.co.lossvoid.form.OrderRequest;
import jp.co.lossvoid.form.StatusUpdateRequest;
import jp.co.lossvoid.repository.OrderRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class OrderServiceTest {
    @Mock OrderRepository orderRepository;
    @Mock KitchenUpdateBroadcaster broadcaster;
    private OrderService service;

    @BeforeEach
    void setUp() {
        service = new OrderService(orderRepository, broadcaster);
    }

    @Test
    void createsChickenOrderWithoutBakedStockReconciliation() {
        OrderRequest request = orderWith("2402", 5);

        service.createOrder(request);

        InOrder order = inOrder(orderRepository, broadcaster);
        order.verify(orderRepository).create(request);
        order.verify(broadcaster).notifyKitchenAfterCommit();
    }

    @Test
    void completesChickenWithoutConsumingBakedStock() {
        StatusUpdateRequest request = new StatusUpdateRequest("KITCHEN_READY", false);

        service.updateItemStatus(55L, request);

        verify(orderRepository).updateItemStatus(55L, request);
        verify(broadcaster).notifyKitchenAfterCommit();
    }

    @Test
    void notifiesKitchenForOtherOrders() {
        OrderRequest request = orderWith("2101", 1);

        service.createOrder(request);

        verify(broadcaster).notifyKitchenAfterCommit();
    }

    @Test
    void normalizesExistingRiceBeforeLoadingKitchenOrders() {
        when(orderRepository.findKitchenOrders()).thenReturn(List.of());

        service.getKitchenOrders();

        InOrder order = inOrder(orderRepository);
        order.verify(orderRepository).markFloorItemsKitchenReady();
        order.verify(orderRepository).findKitchenOrders();
    }

    private OrderRequest orderWith(String code, int quantity) {
        return new OrderRequest("01", 2, "SELF",
            List.of(new OrderItemRequest(code, "テスト商品", 500, quantity, null)));
    }
}
