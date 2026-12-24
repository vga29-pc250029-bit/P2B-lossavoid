package jp.co.lossvoid.repository;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jp.co.lossvoid.form.StatusUpdateRequest;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.mockito.InOrder;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

/**
 * DBをモック化し、完成後の巻き戻し拒否、持出し前の状態確認、繰り返し更新の扱いを検証する。
 */
class OrderStatusTransitionRepositoryTest {
    private JdbcTemplate withPastaPair(String secondStatus) {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.query(contains("FOR UPDATE OF d.SERVED"),
            ArgumentMatchers.<RowMapper<OrderRepository.PastaDetail>>any(), eq(7L)))
            .thenReturn(List.of(new OrderRepository.PastaDetail(7L, 1, false, "KITCHEN_READY"),
                                new OrderRepository.PastaDetail(9L, 1, false, secondStatus)));
        return jdbc;
    }

    @Test
    void rejectsPickingUpHalfAPastaPairEvenWithLegacyRequests() {
        JdbcTemplate jdbc = withPastaPair("COOKING");
        OrderRepository repository = new OrderRepository(jdbc);
        for (String status : List.of("FLOOR_PICKED", "DONE", "COMPLETED")) {
            assertThrows(IllegalStateException.class,
                () -> repository.updateItemStatus(7L, new StatusUpdateRequest(status, true)));
        }
        assertThrows(IllegalArgumentException.class,
            () -> repository.updateItemStatus(7L, new StatusUpdateRequest("WAITING", true)));
        verify(jdbc, never()).update(contains("SET SERVED"), eq(7L));
        verify(jdbc, never()).update(contains("SET SERVED"), eq(7L), eq(9L));
    }

    @Test
    void doesNotGroupAnUnrelatedDishOrTheLastTwoOfThree() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        var first = new OrderRepository.PastaDetail(7L, 1, false, "KITCHEN_READY");
        var second = new OrderRepository.PastaDetail(9L, 1, false, "COOKING");
        var served = new OrderRepository.PastaDetail(11L, 1, true, "FLOOR_PICKED");
        when(jdbc.query(contains("FOR UPDATE OF d.SERVED"),
            ArgumentMatchers.<RowMapper<OrderRepository.PastaDetail>>any(), eq(5L)))
            .thenReturn(List.of(first, second));
        when(jdbc.query(contains("FOR UPDATE OF d.SERVED"),
            ArgumentMatchers.<RowMapper<OrderRepository.PastaDetail>>any(), eq(7L)))
            .thenReturn(List.of(first, second, served));
        when(jdbc.update(contains("SET STATUS = 'FLOOR_PICKED'"), eq(5L))).thenReturn(1);
        when(jdbc.update(contains("SET STATUS = 'FLOOR_PICKED'"), eq(7L))).thenReturn(1);
        OrderRepository repository = new OrderRepository(jdbc);
        StatusUpdateRequest request = new StatusUpdateRequest("FLOOR_PICKED", true);
        repository.updateItemStatus(5L, request);
        repository.updateItemStatus(7L, request);
        verify(jdbc).update(contains("SET SERVED = 1"), eq(5L));
        verify(jdbc).update(contains("SET SERVED = 1"), eq(7L));
    }

    @Test
    void recordsBothPastaPickupsWithOneTimestampAndRejectsPartialUpdates() {
        JdbcTemplate jdbc = withPastaPair("KITCHEN_READY");
        when(jdbc.update(contains("AND STATUS = 'KITCHEN_READY'"), eq(7L), eq(9L))).thenReturn(2, 2, 1);
        when(jdbc.update(contains("SERVED_AT = CURRENT_TIMESTAMP"), eq(7L), eq(9L))).thenReturn(2, 1);
        OrderRepository repository = new OrderRepository(jdbc);
        StatusUpdateRequest request = new StatusUpdateRequest("FLOOR_PICKED", true);

        assertDoesNotThrow(() -> repository.updateItemStatus(7L, request));
        verify(jdbc).update(contains("SERVED_AT = CURRENT_TIMESTAMP"), eq(7L), eq(9L));
        verify(jdbc, never()).update(contains("SET SERVED"), eq(7L));
        assertThrows(IllegalStateException.class, () -> repository.updateItemStatus(7L, request));
        assertThrows(IllegalStateException.class, () -> repository.updateItemStatus(7L, request));
    }

    @Test
    void rejectsRewindAfterKitchenReadyWithoutChangingOrderDetails() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        OrderRepository repository = new OrderRepository(jdbc);

        IllegalStateException exception = assertThrows(IllegalStateException.class,
            () -> repository.updateItemStatus(7L, new StatusUpdateRequest("WAITING", false)));

        verify(jdbc).update(contains("AND STATUS IN ('WAITING', 'COOKING')"),
            eq("WAITING"), eq("WAITING"), eq("WAITING"), eq("WAITING"), eq(7L));
        verify(jdbc, never()).update(contains("UPDATE ORDER_DETAILS"),
            eq(0), eq(0), eq("WAITING"), eq(7L));
        org.junit.jupiter.api.Assertions.assertTrue(exception.getMessage().contains("WAITING"));
    }

    @Test
    void permitsOnlyPreReadyWaitingAndCookingTransitionsAndUpdatesDetailsAfterward() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.update(contains("AND STATUS IN ('WAITING', 'COOKING')"),
            eq("COOKING"), eq("COOKING"), eq("COOKING"), eq("COOKING"), eq(7L)))
            .thenReturn(1);
        OrderRepository repository = new OrderRepository(jdbc);

        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("cooking", false)));

        InOrder updates = inOrder(jdbc);
        updates.verify(jdbc).update(contains("UPDATE COOKING_TASKS"),
            eq("COOKING"), eq("COOKING"), eq("COOKING"), eq("COOKING"), eq(7L));
        updates.verify(jdbc).update(contains("UPDATE ORDER_DETAILS"),
            eq(0), eq(0), eq("COOKING"), eq(7L));
    }

    @Test
    void keepsReadyPickupAndLegacyUpdatesIdempotent() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.update(contains("SET STATUS = 'KITCHEN_READY'"), eq(7L))).thenReturn(1);
        when(jdbc.update(contains("SET STATUS = 'FLOOR_PICKED'"), eq(7L))).thenReturn(1);
        OrderRepository repository = new OrderRepository(jdbc);

        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("KITCHEN_READY", null)));
        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("KITCHEN_READY", null)));
        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("FLOOR_PICKED", true)));
        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("FLOOR_PICKED", true)));
        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("COMPLETED", true)));
        assertDoesNotThrow(() -> repository.updateItemStatus(
            7L, new StatusUpdateRequest("DONE", true)));

        verify(jdbc, org.mockito.Mockito.times(2))
            .update(contains("SET STATUS = 'KITCHEN_READY'"), eq(7L));
        verify(jdbc, org.mockito.Mockito.times(4))
            .update(contains("SET STATUS = 'FLOOR_PICKED'"), eq(7L));
    }
}
