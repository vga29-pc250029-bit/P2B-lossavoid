package jp.co.lossvoid;

import static org.mockito.ArgumentMatchers.any;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.time.LocalDateTime;
import java.util.List;
import jp.co.lossvoid.bean.MenuDto;
import jp.co.lossvoid.bean.KitchenEquipment;
import jp.co.lossvoid.bean.OrderDto;
import jp.co.lossvoid.bean.StaffDto;
import jp.co.lossvoid.form.StaffRequest;
import jp.co.lossvoid.form.StatusUpdateRequest;
import jp.co.lossvoid.repository.MenuRepository;
import jp.co.lossvoid.repository.KitchenEquipmentRepository;
import jp.co.lossvoid.repository.OrderRepository;
import jp.co.lossvoid.repository.StaffRepository;
import jp.co.lossvoid.service.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * DB処理をモックに置き換え、LAN向け画面・API、認証機能の廃止、主要操作を検証する。
 */
@WebMvcTest
class MigrationRoutesTest {
    @Autowired MockMvc mvc;
    @MockitoBean MenuRepository menuRepository;
    @MockitoBean KitchenEquipmentRepository kitchenEquipment;
    @MockitoBean OrderRepository orderRepository;
    @MockitoBean StaffRepository staffRepository;
    @MockitoBean OrderService orderService;
    @MockitoBean StaffService staffService;
    @MockitoBean AllergyService allergyService;
    @MockitoBean KitchenUpdateBroadcaster kitchenUpdateBroadcaster;
    @MockitoBean ChickenPrepService chickenPrepService;

    @Test
    void sharesEquipmentSettingsWithTheKitchenAndRejectsInvalidCounts() throws Exception {
        mvc.perform(get("/lossavoid/admin.html").contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(content().string(containsString("厨房設備設定")))
            .andExpect(content().string(containsString("/lossavoid/js/kitchen-equipment.js")));
        when(kitchenEquipment.get()).thenReturn(new KitchenEquipment(1, 4, 5));
        mvc.perform(get("/api/kitchen/equipment")).andExpect(status().isOk())
            .andExpect(jsonPath("$.teboCount").value(4)).andExpect(jsonPath("$.ihCount").value(5));
        when(kitchenEquipment.save(3, 2)).thenReturn(new KitchenEquipment(1, 3, 2));
        mvc.perform(put("/api/kitchen/equipment").contentType("application/json")
            .content("{\"teboCount\":3,\"ihCount\":2}")).andExpect(status().isOk())
            .andExpect(jsonPath("$.storeId").value(1)).andExpect(jsonPath("$.ihCount").value(2));
        verify(kitchenEquipment).save(3, 2);
        for (String invalid : List.of("0", "-1", "100", "2.5", "null")) {
            mvc.perform(put("/api/kitchen/equipment").contentType("application/json")
                .content("{\"teboCount\":" + invalid + ",\"ihCount\":5}")).andExpect(status().isBadRequest());
            mvc.perform(put("/api/kitchen/equipment").contentType("application/json")
                .content("{\"teboCount\":4,\"ihCount\":" + invalid + "}")).andExpect(status().isBadRequest());
        }
    }

    @Test
    void rendersTheSeparatedCustomerPages() throws Exception {
        mvc.perform(get("/")).andExpect(redirectedUrl("/customer/table"));
        for (String path : List.of("/customer/table", "/customer/menu", "/customer/cart", "/customer/history",
                "/customer/order/confirm", "/customer/menu/2101", "/customer/menu/2101/quantity")) {
            mvc.perform(get(path)).andExpect(status().isOk());
        }
    }

    @Test
    void productPopupPagesKeepTheMenuAsTheirBackground() throws Exception {
        for (String path : List.of("/customer/menu/1205", "/customer/menu/1205/quantity")) {
            mvc.perform(get("/lossavoid" + path).contextPath("/lossavoid"))
                .andExpect(status().isOk())
                .andExpect(xpath("//body/@data-menu-code").string("1205"))
                .andExpect(xpath("//*[@id='menu-grid']").exists())
                .andExpect(xpath("//*[@id='menu-scroll']").exists())
                .andExpect(xpath("//*[@id='category-tabs']").exists())
                .andExpect(xpath("//*[@id='search-input']").exists())
                .andExpect(xpath("//*[@id='qty-overlay']").exists());
        }
        mvc.perform(get("/customer/menu/1205/quantity"))
            .andExpect(xpath("//body/@data-quantity-mode").string("true"));
    }

    @Test
    void orderCartsSubmitWithoutAnExtraConfirmationPage() throws Exception {
        for (String path : List.of("/customer/cart", "/admin/orders/cart")) {
            mvc.perform(get("/lossavoid" + path).contextPath("/lossavoid"))
                .andExpect(status().isOk())
                .andExpect(xpath("//button[@id='submit-btn']/@onclick").string("submitOrder()"))
                .andExpect(xpath("//button[@id='submit-btn']/@type").string("button"))
                .andExpect(xpath("//button[@id='submit-btn']").string(containsString("注文する")))
                .andExpect(content().string(not(containsString("/customer/order/confirm"))))
                .andExpect(content().string(not(containsString("/admin/orders/confirm"))));
        }
    }

    @Test
    void rendersAllAdministrativePagesWithoutLogin() throws Exception {
        for (String path : List.of("/admin", "/admin/orders/new", "/admin/orders/cart", "/admin/orders/confirm",
                "/admin/orders", "/admin/orders/edit", "/admin/orders/cancel", "/admin/orders/merge",
                "/admin/stock", "/admin/allergens", "/admin/staff", "/admin/staff/register",
                "/admin/staff/update", "/admin/staff/confirm")) {
            mvc.perform(get(path)).andExpect(status().isOk())
                .andExpect(header().doesNotExist("WWW-Authenticate"));
        }
    }

    @Test
    void providesLanStaffManagementWithoutAuthentication() throws Exception {
        when(staffService.getStaff()).thenReturn(List.of());
        mvc.perform(get("/admin")).andExpect(status().isOk())
            .andExpect(xpath("//*[@id='staff-management-tile']").exists())
            .andExpect(content().string(not(containsString("logoutAdmin"))));
        mvc.perform(get("/api/staff")).andExpect(status().isOk()).andExpect(content().json("[]"));
        StaffDto staff = new StaffDto("T001", "Member", "EMPLOYEE", true);
        when(staffService.createStaff(any())).thenReturn(staff);
        mvc.perform(post("/api/staff").contentType("application/json")
                .content("{\"code\":\"T001\",\"name\":\"Member\",\"role\":\"EMPLOYEE\",\"enabled\":true}"))
            .andExpect(status().isCreated()).andExpect(jsonPath("$.code").value("T001"));
        verify(staffService).createStaff(new StaffRequest("T001", "Member", "EMPLOYEE", true));
    }

    @Test
    void rendersKitchenPagesAndTheOrderDetail() throws Exception {
        when(orderService.getKitchenOrders()).thenReturn(List.of());
        when(orderRepository.findById(1L)).thenReturn(new OrderDto(1L, "01", 2, "WAITING", "SELF", LocalDateTime.now(), List.of()));
        for (String path : List.of("/kitchen", "/kitchen/served", "/kitchen/tables", "/kitchen/orders/1",
                "/kitchen/tasks", "/kitchen/cooking", "/kitchen/priority", "/kitchen/simulator")) {
            mvc.perform(get(path)).andExpect(status().isOk());
        }
    }

    @Test
    void exposesSystemChickenBatchesSeparatelyFromCustomerOrders() throws Exception {
        var summary = new ChickenPrepService.Summary(true, 6, 6, 4, 2, 0, 0, 0, 9, 60,
            LocalDateTime.of(2026, 11, 12, 12, 0), List.of());
        when(chickenPrepService.summary()).thenReturn(summary);
        when(chickenPrepService.start(7L)).thenReturn(summary);
        mvc.perform(get("/api/kitchen/chicken-prep"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.targetQty").value(6))
            .andExpect(jsonPath("$.readyQty").value(4));
        mvc.perform(patch("/api/kitchen/chicken-prep/7/start"))
            .andExpect(status().isOk());
        verify(chickenPrepService).start(7L);
    }

    @Test
    void keepsOrderValidationAndIndividualCancellation() throws Exception {
        mvc.perform(post("/api/orders").contentType("application/json").content("""
            {"table":"01","guestCount":0,"orderMethod":"SELF",
             "items":[{"code":"2101","name":"Doria","price":300,"qty":1}]}
            """)).andExpect(status().isBadRequest());
        mvc.perform(patch("/api/orders/1/items/2/cancel-one"))
            .andExpect(status().isOk());
        verify(orderService).cancelOneItem(1L, 2L);
    }

    @Test
    void acceptsTheTwoStageKitchenWorkflow() throws Exception {
        mvc.perform(patch("/api/kitchen/order-items/7")
                .contentType("application/json")
                .content("{\"status\":\"KITCHEN_READY\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ok").value(true));
        mvc.perform(patch("/api/kitchen/order-items/7")
                .contentType("application/json")
                .content("{\"status\":\"FLOOR_PICKED\",\"served\":true}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ok").value(true));

        verify(orderService).updateItemStatus(7L, new StatusUpdateRequest("KITCHEN_READY", null));
        verify(orderService).updateItemStatus(7L, new StatusUpdateRequest("FLOOR_PICKED", true));
    }

    @Test
    void rejectsMenuCodesAndPricesOutsideTheNativeNumberTypes() throws Exception {
        mvc.perform(post("/api/orders").contentType("application/json").content("""
            {"table":"01","guestCount":2,"orderMethod":"SELF",
             "items":[{"code":"not-a-number","name":"Doria","price":300,"qty":1}]}
            """)).andExpect(status().isBadRequest());
        mvc.perform(post("/api/orders").contentType("application/json").content("""
            {"table":"01","guestCount":2,"orderMethod":"SELF",
             "items":[{"code":"2101","name":"Doria","price":100000000,"qty":1}]}
            """)).andExpect(status().isBadRequest());
    }

    @Test
    void rendersAssetsAndNavigationWithinTheContextPath() throws Exception {
        mvc.perform(get("/lossavoid/customer/table").contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(content().string(containsString("content=\"/lossavoid/\"")))
            .andExpect(content().string(containsString("src=\"/lossavoid/js/app-path.js\"")))
            .andExpect(content().string(containsString("href=\"/lossavoid/css/customer.css\"")))
            .andExpect(content().string(not(containsString("<<<<<<<"))));
        mvc.perform(get("/lossavoid/admin/staff/register").contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(xpath("//*[@id='staff-reg-code']").exists())
            .andExpect(xpath("//input[@type='password']").doesNotExist())
            .andExpect(content().string(not(containsString("<<<<<<<"))));
    }

    @Test
    void menuImageUrlsIncludeTheContextPath() throws Exception {
        when(menuRepository.findAll()).thenReturn(List.of(new MenuDto(
            "2101", "Doria", 300, "rice", "kitchen", 6,
            "/images/2101.png", 10, false, List.of("milk"))));
        mvc.perform(get("/lossavoid/api/menus").contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].imageUrl").value("/lossavoid/images/2101.png"));
    }

    @Test
    void removesLoginLogoutAndAuthenticationApiRoutes() throws Exception {
        for (String path : List.of("/staff/login", "/staff/logout", "/logout.html", "/api/auth/me")) {
            mvc.perform(get("/lossavoid" + path).contextPath("/lossavoid"))
                .andExpect(status().isNotFound()).andExpect(header().doesNotExist("WWW-Authenticate"));
        }
        mvc.perform(post("/api/auth/logout")).andExpect(status().isNotFound());
    }

    @Test
    void preservesTheRegistrationConfirmationRoute() throws Exception {
        mvc.perform(post("/admin/staff/register"))
            .andExpect(status().isOk()).andExpect(view().name("customer/staff-confirm"));
    }
}
