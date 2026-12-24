package jp.co.lossvoid.service;

import jp.co.lossvoid.form.MergeRequest;
import jp.co.lossvoid.bean.OrderDto;
import jp.co.lossvoid.form.OrderRequest;
import jp.co.lossvoid.form.StatusUpdateRequest;
import jp.co.lossvoid.form.TableChangeRequest;
import jp.co.lossvoid.repository.OrderRepository;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 注文の保存処理とKDSへの更新通知をつなぐ。DBの更新処理が戻ってから再取得の合図を送る。
 */
@Service
public class OrderService {
    private final OrderRepository orderRepository;
    private final KitchenUpdateBroadcaster kitchenUpdateBroadcaster;

    public OrderService(OrderRepository orderRepository, KitchenUpdateBroadcaster kitchenUpdateBroadcaster) {
        this.orderRepository = orderRepository;
        this.kitchenUpdateBroadcaster = kitchenUpdateBroadcaster;
    }

    @Transactional
    public OrderDto createOrder(OrderRequest request) {
        OrderDto order = orderRepository.create(request);
        kitchenUpdateBroadcaster.notifyKitchenAfterCommit();
        return order;
    }

    public List<OrderDto> getOrdersByTable(String tableNo) {
        return orderRepository.findByTable(tableNo);
    }

    @Transactional
    public List<OrderDto> getKitchenOrders() {
        orderRepository.markFloorItemsKitchenReady();
        return orderRepository.findKitchenOrders();
    }

    public void changeTable(Long orderId, TableChangeRequest request) {
        orderRepository.changeTable(orderId, request);
        kitchenUpdateBroadcaster.notifyKitchen();
    }

    @Transactional
    public void updateItemStatus(Long orderItemId, StatusUpdateRequest request) {
        orderRepository.updateItemStatus(orderItemId, request);
        kitchenUpdateBroadcaster.notifyKitchenAfterCommit();
    }

    public void cancelOrder(Long orderId) {
        orderRepository.cancelOrder(orderId);
        kitchenUpdateBroadcaster.notifyKitchen();
    }

    public void cancelOneItem(Long orderId, Long orderItemId) {
        orderRepository.cancelOneItem(orderId, orderItemId);
        kitchenUpdateBroadcaster.notifyKitchen();
    }

    public OrderDto mergeOrders(MergeRequest request) {
        OrderDto order = orderRepository.merge(request);
        kitchenUpdateBroadcaster.notifyKitchen();
        return order;
    }
}
