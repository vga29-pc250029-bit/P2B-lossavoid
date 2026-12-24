package jp.co.lossvoid.repository;

import jp.co.lossvoid.form.MergeRequest;
import jp.co.lossvoid.bean.OrderDto;
import jp.co.lossvoid.bean.OrderItemDto;
import jp.co.lossvoid.form.OrderItemRequest;
import jp.co.lossvoid.form.OrderRequest;
import jp.co.lossvoid.form.StatusUpdateRequest;
import jp.co.lossvoid.form.TableChangeRequest;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 来店・注文・商品1個ごとの明細・調理タスクをOracleへ保存する。関連する更新はトランザクション内で揃える。
 */
@Repository
public class OrderRepository {
    private static final Set<String> FLOOR_READY_MENU_CODES = Set.of("3101", "3102", "3103");
    private static final String ORDER_SELECT = """
        SELECT o.ORDER_ID, c.TABLE_NO, c.NUMBER_OF_PEOPLE AS GUEST_COUNT,
               o.ORDER_STATUS AS STATUS, o.ORDER_METHOD, o.ORDER_TIME AS CREATED_AT
        FROM ORDERS o JOIN CUSTOMERS c ON c.CUSTOMER_ID = o.CUSTOMER_ID
        """;
    private final JdbcTemplate jdbcTemplate;

    public OrderRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    // 数量3の商品でも明細と調理タスクは3組作り、個別の完成・提供・取消を可能にする。
    @Transactional
    public OrderDto create(OrderRequest request) {
        Long customerId = resolveCustomer(request.table(), request.guestCount());
        Long orderId = jdbcTemplate.queryForObject("SELECT SEQ_ORDERS.NEXTVAL FROM DUAL", Long.class);
        jdbcTemplate.update("""
            INSERT INTO ORDERS (ORDER_ID, CUSTOMER_ID, ORDER_STATUS, ORDER_TIME, ORDER_METHOD, UPDATED_AT)
            VALUES (?, ?, 'WAITING', CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)
            """, orderId, customerId, request.orderMethod());

        for (OrderItemRequest item : request.items()) {
            for (int unit = 0; unit < item.qty(); unit++) {
                Long detailId = jdbcTemplate.queryForObject("SELECT SEQ_ORDER_DETAILS.NEXTVAL FROM DUAL", Long.class);
                jdbcTemplate.update("""
                    INSERT INTO ORDER_DETAILS (ORDER_DETAIL_ID, ORDER_ID, MENU_ID, MENU_NAME, PRICE, QUANTITY, NOTE)
                    VALUES (?, ?, ?, ?, ?, 1, ?)
                    """, detailId, orderId, Long.parseLong(item.code()), item.name(), item.price(), item.note());
                if (FLOOR_READY_MENU_CODES.contains(item.code())) {
                    // ライスは調理工程を持たないため、注文時点からフロア持出し待ちにする。
                    jdbcTemplate.update("""
                        INSERT INTO COOKING_TASKS
                            (TASK_ID, ORDER_DETAIL_ID, STATUS, PRIORITY_ORDER, END_TIME)
                        VALUES (SEQ_COOKING_TASKS.NEXTVAL, ?, 'KITCHEN_READY', 1, CURRENT_TIMESTAMP)
                        """, detailId);
                } else {
                    jdbcTemplate.update("""
                        INSERT INTO COOKING_TASKS (TASK_ID, ORDER_DETAIL_ID, STATUS, PRIORITY_ORDER)
                        VALUES (SEQ_COOKING_TASKS.NEXTVAL, ?, 'WAITING', 1)
                        """, detailId);
                }
            }
        }
        return findById(orderId);
    }

    public List<OrderDto> findByTable(String tableNo) {
        return jdbcTemplate.query(ORDER_SELECT + """
            WHERE c.TABLE_NO = ? AND o.ORDER_STATUS <> 'CANCELED'
            ORDER BY o.ORDER_TIME DESC, o.ORDER_ID DESC
            """, orderMapper(), tableNo);
    }

    public List<OrderDto> findKitchenOrders() {
        return jdbcTemplate.query(ORDER_SELECT + """
            WHERE o.ORDER_STATUS NOT IN ('CLOSED', 'CANCELED')
            ORDER BY o.ORDER_TIME, o.ORDER_ID
            """, orderMapper());
    }

    /**
     * 旧バージョンで未調理として登録されたライスを、フロア持出し待ちへ補正する。
     */
    public int markFloorItemsKitchenReady() {
        return jdbcTemplate.update("""
            UPDATE COOKING_TASKS
            SET STATUS = 'KITCHEN_READY',
                END_TIME = COALESCE(END_TIME, CURRENT_TIMESTAMP)
            WHERE STATUS IN ('WAITING', 'COOKING')
              AND EXISTS (
                  SELECT 1
                  FROM ORDER_DETAILS d
                  WHERE d.ORDER_DETAIL_ID = COOKING_TASKS.ORDER_DETAIL_ID
                    AND d.MENU_ID IN (3101, 3102, 3103)
                    AND d.QUANTITY > 0
              )
            """);
    }

    public OrderDto findById(Long orderId) {
        return jdbcTemplate.queryForObject(ORDER_SELECT + "WHERE o.ORDER_ID = ?", orderMapper(), orderId);
    }

    @Transactional
    public void changeTable(Long orderId, TableChangeRequest request) {
        OrderDto order = findById(orderId);
        Long customerId = resolveCustomer(request.table(), order.guestCount());
        jdbcTemplate.update("""
            UPDATE ORDERS SET CUSTOMER_ID = ?, UPDATED_AT = CURRENT_TIMESTAMP WHERE ORDER_ID = ?
            """, customerId, orderId);
    }

    // キッチン完成と持出しを別段階で保存する。状態の条件付き更新により、完成済みの巻き戻しを拒否する。
    @Transactional
    public void updateItemStatus(Long orderItemId, StatusUpdateRequest request) {
        String requestedStatus = request.status().trim().toUpperCase(Locale.ROOT);

        // 完成の再送でも最初の完成時刻を残す。この段階ではまだ提供済みにはしない。
        if ("KITCHEN_READY".equals(requestedStatus)) {
            int updated = jdbcTemplate.update("""
                UPDATE COOKING_TASKS
                SET STATUS = 'KITCHEN_READY',
                    END_TIME = COALESCE(END_TIME, CURRENT_TIMESTAMP)
                WHERE ORDER_DETAIL_ID = ?
                  AND STATUS IN ('WAITING', 'COOKING', 'KITCHEN_READY')
                """, orderItemId);
            if (updated == 0) {
                throw new IllegalStateException("The order item cannot be marked kitchen-ready from its current state");
            }
            return;
        }

        boolean legacyPickup = ("COMPLETED".equals(requestedStatus) || "DONE".equals(requestedStatus))
                && Boolean.TRUE.equals(request.served());
        if (("FLOOR_PICKED".equals(requestedStatus) || legacyPickup) && pickUpPastaPair(orderItemId)) {
            return;
        }

        // キッチン完成後だけ持出しを許可し、提供フラグと最初の持出し時刻を同じトランザクションで記録する。
        if ("FLOOR_PICKED".equals(requestedStatus)) {
            int updated = jdbcTemplate.update("""
                UPDATE COOKING_TASKS
                SET STATUS = 'FLOOR_PICKED'
                WHERE ORDER_DETAIL_ID = ?
                  AND STATUS IN ('KITCHEN_READY', 'FLOOR_PICKED')
                """, orderItemId);
            if (updated == 0) {
                throw new IllegalStateException("The order item must be kitchen-ready before floor pickup");
            }
            jdbcTemplate.update("""
                UPDATE ORDER_DETAILS
                SET SERVED = 1,
                    SERVED_AT = COALESCE(SERVED_AT, CURRENT_TIMESTAMP)
                WHERE ORDER_DETAIL_ID = ?
                """, orderItemId);
            return;
        }

        // Backward compatibility for the former one-click KDS client.
        if (legacyPickup) {
            jdbcTemplate.update("""
                UPDATE COOKING_TASKS
                SET STATUS = 'FLOOR_PICKED',
                    END_TIME = COALESCE(END_TIME, CURRENT_TIMESTAMP)
                WHERE ORDER_DETAIL_ID = ? AND STATUS <> 'CANCELED'
                """, orderItemId);
            jdbcTemplate.update("""
                UPDATE ORDER_DETAILS
                SET SERVED = 1,
                    SERVED_AT = COALESCE(SERVED_AT, CURRENT_TIMESTAMP)
                WHERE ORDER_DETAIL_ID = ?
                """, orderItemId);
            return;
        }

        if (Boolean.TRUE.equals(request.served()) || !List.of("WAITING", "COOKING").contains(requestedStatus)) {
            throw new IllegalArgumentException("Unsupported cooking status: " + requestedStatus);
        }

        int updated = jdbcTemplate.update("""
            UPDATE COOKING_TASKS
            SET STATUS = ?,
                START_TIME = CASE WHEN ? = 'COOKING' THEN COALESCE(START_TIME, CURRENT_TIMESTAMP)
                                  WHEN ? = 'WAITING' THEN NULL ELSE START_TIME END,
                END_TIME = CASE WHEN ? = 'WAITING' THEN NULL ELSE END_TIME END
            WHERE ORDER_DETAIL_ID = ?
              AND STATUS IN ('WAITING', 'COOKING')
            """, requestedStatus, requestedStatus, requestedStatus, requestedStatus, orderItemId);
        if (updated == 0) {
            throw new IllegalStateException(
                "The order item cannot transition to " + requestedStatus + " from its current state");
        }

        Integer served = request.served() == null ? null : request.served() ? 1 : 0;
        jdbcTemplate.update("""
            UPDATE ORDER_DETAILS
            SET SERVED = COALESCE(?, SERVED),
                SERVED_AT = CASE WHEN ? = 0 AND ? = 'WAITING' THEN NULL ELSE SERVED_AT END
            WHERE ORDER_DETAIL_ID = ?
            """, served, served, requestedStatus, orderItemId);
    }

    record PastaDetail(long id, int qty, boolean served, String status) {}

    // 卓番ではなく伝票で判定。提供済みも数え、3皿以上の伝票で残り2皿を後から組にしない。
    private boolean pickUpPastaPair(Long itemId) {
        List<PastaDetail> pasta = jdbcTemplate.query("""
            SELECT d.ORDER_DETAIL_ID, d.QUANTITY, d.SERVED, t.STATUS
            FROM ORDER_DETAILS d
            JOIN MENUS m ON m.MENU_ID = d.MENU_ID
            LEFT JOIN COOKING_TASKS t ON t.ORDER_DETAIL_ID = d.ORDER_DETAIL_ID
            WHERE d.ORDER_ID = (SELECT ORDER_ID FROM ORDER_DETAILS WHERE ORDER_DETAIL_ID = ?)
              AND LOWER(m.CATEGORY) = 'pasta'
              AND d.QUANTITY > 0 AND COALESCE(t.STATUS, 'WAITING') <> 'CANCELED'
            ORDER BY d.ORDER_DETAIL_ID
            FOR UPDATE OF d.SERVED
            """, (rs, index) -> new PastaDetail(rs.getLong("ORDER_DETAIL_ID"), rs.getInt("QUANTITY"),
                rs.getInt("SERVED") == 1, rs.getString("STATUS")), itemId);
        if (pasta.size() != 2 || pasta.stream().noneMatch(row -> row.id() == itemId)
                || pasta.stream().anyMatch(row -> row.qty() != 1 || row.served())) {
            return false;
        }
        if (pasta.stream().anyMatch(row -> !"KITCHEN_READY".equals(row.status()))) {
            throw new IllegalStateException("パスタ2皿の調理完了後に持ち出してください");
        }

        // 取消や別端末の更新と競合したら、@Transactional で両方をロールバックする。
        long first = pasta.get(0).id(), second = pasta.get(1).id();
        int tasks = jdbcTemplate.update("""
            UPDATE COOKING_TASKS SET STATUS = 'FLOOR_PICKED'
            WHERE ORDER_DETAIL_ID IN (?, ?) AND STATUS = 'KITCHEN_READY'
            """, first, second);
        if (tasks != 2 || jdbcTemplate.update("""
            UPDATE ORDER_DETAILS SET SERVED = 1, SERVED_AT = CURRENT_TIMESTAMP
            WHERE ORDER_DETAIL_ID IN (?, ?) AND SERVED = 0 AND QUANTITY = 1
            """, first, second) != 2) {
            throw new IllegalStateException("パスタの状態が変わりました。再確認してください");
        }
        return true;
    }

    public void cancelOrder(Long orderId) {
        jdbcTemplate.update("""
            UPDATE ORDERS SET ORDER_STATUS = 'CANCELED', UPDATED_AT = CURRENT_TIMESTAMP WHERE ORDER_ID = ?
            """, orderId);
    }

    // 対象を行ロックして1個だけ取り消す。最後の1個なら調理タスクも取消し、明細が空の注文を取消状態へ揃える。
    @Transactional
    public void cancelOneItem(Long orderId, Long orderItemId) {
        Integer quantity = jdbcTemplate.queryForObject("""
            SELECT d.QUANTITY FROM ORDER_DETAILS d
            WHERE d.ORDER_ID = ? AND d.ORDER_DETAIL_ID = ? AND d.QUANTITY > 0
            FOR UPDATE
            """, Integer.class, orderId, orderItemId);
        if (quantity == null || quantity < 1) {
            throw new IllegalStateException("The order item has already been canceled");
        }
        if (quantity > 1) {
            jdbcTemplate.update("""
                UPDATE ORDER_DETAILS SET QUANTITY = QUANTITY - 1
                WHERE ORDER_ID = ? AND ORDER_DETAIL_ID = ?
                """, orderId, orderItemId);
        } else {
            jdbcTemplate.update("""
                UPDATE ORDER_DETAILS SET QUANTITY = 0, SERVED = 0, SERVED_AT = NULL
                WHERE ORDER_ID = ? AND ORDER_DETAIL_ID = ?
                """, orderId, orderItemId);
            jdbcTemplate.update("""
                UPDATE COOKING_TASKS SET STATUS = 'CANCELED' WHERE ORDER_DETAIL_ID = ?
                """, orderItemId);
        }
        jdbcTemplate.update("""
            UPDATE ORDERS
            SET ORDER_STATUS = CASE WHEN EXISTS (
                    SELECT 1 FROM ORDER_DETAILS WHERE ORDER_ID = ? AND QUANTITY > 0
                ) THEN ORDER_STATUS ELSE 'CANCELED' END,
                UPDATED_AT = CURRENT_TIMESTAMP
            WHERE ORDER_ID = ?
            """, orderId, orderId);
    }

    // 合算先に新しい注文を作ってから元注文を取消す。既存明細のIDや調理状態を直接移す方式ではない。
    @Transactional
    public OrderDto merge(MergeRequest request) {
        List<OrderDto> orders = request.orderIds().stream().map(this::findById).toList();
        List<OrderItemRequest> mergedItems = orders.stream()
            .flatMap(order -> order.items().stream())
            .map(item -> new OrderItemRequest(item.code(), item.name(), item.price(), item.qty(), item.note()))
            .toList();
        Integer guests = orders.stream().map(OrderDto::guestCount).filter(java.util.Objects::nonNull).findFirst().orElse(1);
        OrderDto merged = create(new OrderRequest(request.table(), guests, request.orderMethod(), mergedItems));
        request.orderIds().forEach(this::cancelOrder);
        return merged;
    }

    // 同卓の最新のOPEN来店を再利用する。見つからない場合だけ来店レコードを新規採番する。
    private Long resolveCustomer(String tableNo, Integer guestCount) {
        List<Long> customers = jdbcTemplate.query("""
            SELECT CUSTOMER_ID FROM CUSTOMERS
            WHERE TABLE_NO = ? AND STATUS = 'OPEN'
            ORDER BY VISIT_TIME DESC, CUSTOMER_ID DESC
            """, (rs, rowNum) -> rs.getLong("CUSTOMER_ID"), tableNo);
        if (!customers.isEmpty()) {
            Long customerId = customers.get(0);
            if (guestCount != null) {
                jdbcTemplate.update("UPDATE CUSTOMERS SET NUMBER_OF_PEOPLE = ? WHERE CUSTOMER_ID = ?", guestCount, customerId);
            }
            return customerId;
        }
        Long customerId = jdbcTemplate.queryForObject("SELECT SEQ_CUSTOMERS.NEXTVAL FROM DUAL", Long.class);
        jdbcTemplate.update("""
            INSERT INTO CUSTOMERS (CUSTOMER_ID, TABLE_NO, NUMBER_OF_PEOPLE, VISIT_TIME, STATUS)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP, 'OPEN')
            """, customerId, tableNo, guestCount == null ? 1 : guestCount);
        return customerId;
    }

    private RowMapper<OrderDto> orderMapper() {
        return (rs, rowNum) -> new OrderDto(
            rs.getLong("ORDER_ID"), rs.getString("TABLE_NO"), rs.getObject("GUEST_COUNT", Integer.class),
            rs.getString("STATUS"), rs.getString("ORDER_METHOD"), rs.getObject("CREATED_AT", LocalDateTime.class),
            findItems(rs.getLong("ORDER_ID")));
    }

    // 取消済みや数量0の明細を除き、調理タスクがない旧明細はWAITINGとして読み出す。
    private List<OrderItemDto> findItems(Long orderId) {
        return jdbcTemplate.query("""
            SELECT d.ORDER_DETAIL_ID AS ORDER_ITEM_ID, TO_CHAR(d.MENU_ID) AS MENU_CODE,
                   d.MENU_NAME, d.PRICE, d.QUANTITY AS QTY, COALESCE(t.STATUS, 'WAITING') AS COOK_STATUS,
                   t.END_TIME AS KITCHEN_READY_AT, d.SERVED, d.SERVED_AT, d.NOTE
            FROM ORDER_DETAILS d LEFT JOIN COOKING_TASKS t ON t.ORDER_DETAIL_ID = d.ORDER_DETAIL_ID
            WHERE d.ORDER_ID = ? AND d.QUANTITY > 0 AND COALESCE(t.STATUS, 'WAITING') <> 'CANCELED'
            ORDER BY d.ORDER_DETAIL_ID
            """, (rs, rowNum) -> new OrderItemDto(
                rs.getLong("ORDER_ITEM_ID"), rs.getString("MENU_CODE"), rs.getString("MENU_NAME"),
                rs.getInt("PRICE"), rs.getInt("QTY"), rs.getString("COOK_STATUS"),
                rs.getObject("KITCHEN_READY_AT", LocalDateTime.class), rs.getInt("SERVED") == 1,
                rs.getObject("SERVED_AT", LocalDateTime.class), rs.getString("NOTE")
            ), orderId);
    }
}
