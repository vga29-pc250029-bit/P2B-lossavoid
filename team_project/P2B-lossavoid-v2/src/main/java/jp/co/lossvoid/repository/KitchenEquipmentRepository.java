package jp.co.lossvoid.repository;

import jp.co.lossvoid.bean.KitchenEquipment;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class KitchenEquipmentRepository {
    private final JdbcTemplate jdbc;
    private final int storeId;

    public KitchenEquipmentRepository(JdbcTemplate jdbc, @Value("${app.store-id:1}") int storeId) {
        this.jdbc = jdbc;
        this.storeId = storeId;
    }

    public KitchenEquipment get() {
        return jdbc.query("SELECT TEBO_COUNT, IH_COUNT FROM STORES WHERE STORE_ID = ?",
            (rs, index) -> new KitchenEquipment(storeId, rs.getInt("TEBO_COUNT"), rs.getInt("IH_COUNT")),
            storeId).stream().findFirst().orElseGet(() -> new KitchenEquipment(storeId, 4, 5));
    }

    // 店舗IDはブラウザーから受け取らず、担当者登録と同じサーバー設定で限定する。
    public KitchenEquipment save(int teboCount, int ihCount) {
        jdbc.update("""
            MERGE INTO STORES target
            USING (SELECT ? AS STORE_ID, ? AS TEBO_COUNT, ? AS IH_COUNT FROM DUAL) source
            ON (target.STORE_ID = source.STORE_ID)
            WHEN MATCHED THEN UPDATE SET
                target.TEBO_COUNT = source.TEBO_COUNT, target.IH_COUNT = source.IH_COUNT
            WHEN NOT MATCHED THEN INSERT (STORE_ID, STORE_NAME, ENABLED, TEBO_COUNT, IH_COUNT)
            VALUES (source.STORE_ID, 'lossavoid', 1, source.TEBO_COUNT, source.IH_COUNT)
            """, storeId, teboCount, ihCount);
        return new KitchenEquipment(storeId, teboCount, ihCount);
    }
}
