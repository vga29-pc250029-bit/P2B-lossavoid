package jp.co.lossvoid.repository;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.util.List;
import jp.co.lossvoid.bean.MenuDto;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentMatchers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;

class MenuRepositoryTest {
    // 旧版・配布スキーマ・商品説明入りの3通りで、同じ商品を読み取る。
    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2})
    void readsMenusWithOptionalColumns(int optionalColumns) throws Exception {
        var jdbc = mock(JdbcTemplate.class);
        var rows = mock(ResultSet.class);
        var meta = mock(ResultSetMetaData.class);
        when(rows.getMetaData()).thenReturn(meta);
        when(meta.getColumnCount()).thenReturn(1 + optionalColumns);
        when(meta.getColumnLabel(1)).thenReturn("MENU_NAME");
        if (optionalColumns >= 1) {
            when(meta.getColumnLabel(2)).thenReturn("LEAD_TIME");
            when(rows.getObject(2, Integer.class)).thenReturn(6);
        }
        if (optionalColumns == 2) {
            when(meta.getColumnLabel(3)).thenReturn("DESCRIPTION");
            when(rows.getString(3)).thenReturn("チーズ入り");
        }
        when(rows.next()).thenReturn(true, false);
        when(rows.getString("MENU_NAME")).thenReturn("ドリア");
        when(rows.getString("MENU_ID")).thenReturn("2101");
        when(jdbc.query(anyString(), ArgumentMatchers.<ResultSetExtractor<List<MenuDto>>>any()))
            .thenAnswer(call -> {
                ResultSetExtractor<List<MenuDto>> read = call.getArgument(1);
                return read.extractData(rows);
            });

        var menu = new MenuRepository(jdbc).findAll().get(0);
        assertEquals("2101", menu.code());
        assertEquals("ドリア", menu.name());
        assertEquals(optionalColumns >= 1 ? Integer.valueOf(6) : null, menu.leadTime());
        assertEquals(optionalColumns == 2 ? "チーズ入り" : null, menu.description());
    }
}
