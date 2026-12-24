package jp.co.lossvoid.repository;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import jp.co.lossvoid.bean.MenuDto;

/**
 * OracleのMENUSを画面用DTOへ変換し、在庫を更新する。数値の商品IDは画面側では文字列コードとして扱う。
 */
@Repository
public class MenuRepository {
    private final JdbcTemplate jdbcTemplate;

    public MenuRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    public List<MenuDto> findAll() {
        // 旧環境にない任意列を直接SELECTすると、一覧全体が取得できなくなる。
        return jdbcTemplate.query("SELECT m.* FROM MENUS m ORDER BY m.MENU_ID", rs -> {
            var meta = rs.getMetaData();
            int leadTime = 0;
            int description = 0;
            for (int i = 1; i <= meta.getColumnCount(); i++) {
                String name = meta.getColumnLabel(i);
                if ("LEAD_TIME".equalsIgnoreCase(name)) leadTime = i;
                if ("DESCRIPTION".equalsIgnoreCase(name)) description = i;
            }
            List<MenuDto> menus = new ArrayList<>();
            while (rs.next()) {
                String name = rs.getString("MENU_NAME");
                menus.add(new MenuDto(
                    rs.getString("MENU_ID"), name, rs.getInt("PRICE"),
                    rs.getString("CATEGORY"), rs.getString("PREP_STATION"),
                    rs.getObject("STANDARD_COOK_TIME", Integer.class),
                    leadTime == 0 ? null : rs.getObject(leadTime, Integer.class),
                    description == 0 ? null : rs.getString(description),
                    imageUrl(name), rs.getObject("STOCK_QTY", Integer.class),
                    rs.getInt("SOLD_OUT") == 1, splitAllergens(rs.getString("ALLERGY_INFO"))
                ));
            }
            return menus;
        });
    }

    // 日本語の商品名を画像ファイル名として使うため、URLのパス部分としてエンコードする。
    private String imageUrl(String menuName) {
        return "/images/" + URLEncoder.encode(menuName, StandardCharsets.UTF_8).replace("+", "%20") + ".png";
    }

    // nullは値のクリアではなく変更なしとして扱う。品切れフラグはOracleの0・1へ変換する。
    public void updateStock(String menuCode, Integer stockQty, Boolean soldOut) {
        jdbcTemplate.update("""
            UPDATE MENUS
            SET STOCK_QTY = COALESCE(?, STOCK_QTY),
                SOLD_OUT = COALESCE(?, SOLD_OUT)
            WHERE MENU_ID = ?
            """, stockQty, soldOut == null ? null : soldOut ? 1 : 0, Long.parseLong(menuCode));
    }

    private List<String> splitAllergens(String value) {
        if (value == null || value.isBlank()) return List.of();
        return Arrays.stream(value.split(","))
            .map(String::trim)
            .filter(item -> !item.isEmpty())
            .toList();
    }
}
