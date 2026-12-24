package jp.co.lossvoid.controller.admin;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import java.math.BigDecimal;
import jp.co.lossvoid.bean.KitchenEquipment;
import jp.co.lossvoid.repository.KitchenEquipmentRepository;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/kitchen/equipment")
public class KitchenEquipmentController {
    private final KitchenEquipmentRepository equipment;

    public KitchenEquipmentController(KitchenEquipmentRepository equipment) {
        this.equipment = equipment;
    }

    // 小数を整数に切り捨てず、画面と同じ1～99の範囲で検証する。
    public record Counts(
        @NotNull @Min(1) @Digits(integer = 2, fraction = 0) BigDecimal teboCount,
        @NotNull @Min(1) @Digits(integer = 2, fraction = 0) BigDecimal ihCount
    ) {}

    @GetMapping
    public KitchenEquipment get() {
        return equipment.get();
    }

    @PutMapping
    public KitchenEquipment update(@Valid @RequestBody Counts counts) {
        return equipment.save(counts.teboCount().intValueExact(), counts.ihCount().intValueExact());
    }
}
