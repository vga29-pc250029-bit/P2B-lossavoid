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
import jp.co.lossvoid.config.SecurityConfig;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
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
 * DBと利用者情報をモックに置き換え、実際の認証・CSRF設定で画面とAPIを検証する。
 */
@WebMvcTest
@EnableWebSecurity
@Import(SecurityConfig.class)
class MigrationRoutesTest {
    @Autowired MockMvc mvc;
    @Autowired PasswordEncoder encoder;
    @MockitoBean UserDetailsService users;
    private final MockHttpSession session = new MockHttpSession();

    private RequestPostProcessor csrfFrom(String page) throws Exception {
        var request = mvc.perform(get(page).session(session)).andExpect(status().isOk())
            .andReturn().getRequest();
        var csrf = (CsrfToken) request.getAttribute("_csrf");
        String token = csrf.getToken();
        return update -> {
            update.setSession(session);
            update.addHeader(csrf.getHeaderName(), token);
            return update;
        };
    }

    private void login(String home, String role) throws Exception {
        String name = "test-" + role;
        when(users.loadUserByUsername(name)).thenReturn(
            User.withUsername(name).password(encoder.encode("test-only")).roles(role).build());
        mvc.perform(post(home + "/login").with(csrfFrom(home + "/login"))
                .param("username", name).param("password", "test-only"))
            .andExpect(redirectedUrl(home));
    }

    @Test
    void keepsAdminAndKitchenLoginsIndependentInOneBrowser() throws Exception {
        mvc.perform(get("/admin").session(session)).andExpect(redirectedUrl("/admin/login"));
        mvc.perform(get("/kitchen").session(session)).andExpect(redirectedUrl("/kitchen/login"));
        login("/admin", "SYSTEM_ADMIN");
        var adminCsrf = csrfFrom("/admin");
        login("/kitchen", "KITCHEN");
        mvc.perform(get("/admin").session(session)).andExpect(status().isOk());
        mvc.perform(get("/kitchen").session(session)).andExpect(status().isOk());
        mvc.perform(post("/api/staff").session(session)).andExpect(status().isForbidden());
        mvc.perform(post("/admin/logout").with(adminCsrf)).andExpect(redirectedUrl("/admin/login?logout"));
        mvc.perform(get("/admin").session(session)).andExpect(redirectedUrl("/admin/login"));
        mvc.perform(get("/kitchen").session(session)).andExpect(status().isOk());
    }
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
        login("/admin", "SYSTEM_ADMIN");
        mvc.perform(get("/lossavoid/admin.html").session(session).contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(content().string(containsString("厨房設備設定")))
            .andExpect(content().string(containsString("/lossavoid/js/kitchen-equipment.js")));
        when(kitchenEquipment.get()).thenReturn(new KitchenEquipment(1, 4, 5));
        mvc.perform(get("/api/kitchen/equipment").session(session)).andExpect(status().isOk())
            .andExpect(jsonPath("$.teboCount").value(4)).andExpect(jsonPath("$.ihCount").value(5));
        when(kitchenEquipment.save(3, 2)).thenReturn(new KitchenEquipment(1, 3, 2));
        mvc.perform(put("/api/kitchen/equipment").with(csrfFrom("/admin")).contentType("application/json")
            .content("{\"teboCount\":3,\"ihCount\":2}")).andExpect(status().isOk())
            .andExpect(jsonPath("$.storeId").value(1)).andExpect(jsonPath("$.ihCount").value(2));
        verify(kitchenEquipment).save(3, 2);
        for (String invalid : List.of("0", "-1", "100", "2.5", "null")) {
            mvc.perform(put("/api/kitchen/equipment").with(csrfFrom("/admin")).contentType("application/json")
                .content("{\"teboCount\":" + invalid + ",\"ihCount\":5}")).andExpect(status().isBadRequest());
            mvc.perform(put("/api/kitchen/equipment").with(csrfFrom("/admin")).contentType("application/json")
                .content("{\"teboCount\":4,\"ihCount\":" + invalid + "}")).andExpect(status().isBadRequest());
        }
    }

    @Test
    void rendersTheSeparatedCustomerPages() throws Exception {
        mvc.perform(get("/").session(session)).andExpect(redirectedUrl("/customer/table"));
        for (String path : List.of("/customer/table", "/customer/menu", "/customer/cart", "/customer/history",
                "/customer/order/confirm", "/customer/menu/2101", "/customer/menu/2101/quantity")) {
            mvc.perform(get(path).session(session)).andExpect(status().isOk());
        }
    }

    @Test
    void productPopupPagesKeepTheMenuAsTheirBackground() throws Exception {
        for (String path : List.of("/customer/menu/1205", "/customer/menu/1205/quantity")) {
            mvc.perform(get("/lossavoid" + path).session(session).contextPath("/lossavoid"))
                .andExpect(status().isOk())
                .andExpect(xpath("//body/@data-menu-code").string("1205"))
                .andExpect(xpath("//*[@id='menu-grid']").exists())
                .andExpect(xpath("//*[@id='menu-scroll']").exists())
                .andExpect(xpath("//*[@id='category-tabs']").exists())
                .andExpect(xpath("//*[@id='search-input']").exists())
                .andExpect(xpath("//*[@id='qty-overlay']").exists());
        }
        mvc.perform(get("/customer/menu/1205/quantity").session(session))
            .andExpect(xpath("//body/@data-quantity-mode").string("true"));
    }

    @Test
    void orderCartsSubmitWithoutAnExtraConfirmationPage() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        for (String path : List.of("/customer/cart", "/admin/orders/cart")) {
            mvc.perform(get("/lossavoid" + path).session(session).contextPath("/lossavoid"))
                .andExpect(status().isOk())
                .andExpect(xpath("//button[@id='submit-btn']/@onclick").string("submitOrder()"))
                .andExpect(xpath("//button[@id='submit-btn']/@type").string("button"))
                .andExpect(xpath("//button[@id='submit-btn']").string(containsString("注文する")))
                .andExpect(content().string(not(containsString("/customer/order/confirm"))))
                .andExpect(content().string(not(containsString("/admin/orders/confirm"))));
        }
    }

    @Test
    void rendersAllAdministrativePagesAfterLogin() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        for (String path : List.of("/admin", "/admin/orders/new", "/admin/orders/cart", "/admin/orders/confirm",
                "/admin/orders", "/admin/orders/edit", "/admin/orders/cancel", "/admin/orders/merge",
                "/admin/staff", "/admin/staff/register",
                "/admin/staff/update", "/admin/staff/confirm")) {
            mvc.perform(get(path).session(session)).andExpect(status().isOk())
                .andExpect(xpath("//meta[@name='_csrf']/@content").exists())
                .andExpect(header().doesNotExist("WWW-Authenticate"));
        }
        for (String removed : List.of("/admin/stock", "/admin/allergens")) {
            mvc.perform(get(removed).session(session)).andExpect(status().isNotFound());
        }
    }

    @Test
    void providesStaffManagementAfterLogin() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        when(staffService.getStaff()).thenReturn(List.of());
        mvc.perform(get("/admin").session(session)).andExpect(status().isOk())
            .andExpect(xpath("//*[@id='staff-management-tile']").exists())
            .andExpect(content().string(containsString("/admin/logout")));
        mvc.perform(get("/api/staff").session(session)).andExpect(status().isOk()).andExpect(content().json("[]"));
        StaffDto staff = new StaffDto("T001", "Member", "EMPLOYEE", true);
        when(staffService.createStaff(any())).thenReturn(staff);
        mvc.perform(post("/api/staff").with(csrfFrom("/admin")).contentType("application/json")
                .content("{\"code\":\"T001\",\"name\":\"Member\",\"role\":\"EMPLOYEE\",\"enabled\":true}"))
            .andExpect(status().isCreated()).andExpect(jsonPath("$.code").value("T001"));
        verify(staffService).createStaff(new StaffRequest("T001", "Member", "EMPLOYEE", true));
    }

    @Test
    void rendersKitchenPagesAndTheOrderDetail() throws Exception {
        login("/kitchen", "KITCHEN");
        when(orderService.getKitchenOrders()).thenReturn(List.of());
        when(orderRepository.findById(1L)).thenReturn(new OrderDto(1L, "01", 2, "WAITING", "SELF", LocalDateTime.now(), List.of()));
        for (String path : List.of("/kitchen", "/kitchen/served", "/kitchen/tables", "/kitchen/orders/1",
                "/kitchen/tasks", "/kitchen/cooking", "/kitchen/priority", "/kitchen/simulator")) {
            mvc.perform(get(path).session(session)).andExpect(status().isOk());
        }
    }

    @Test
    void exposesSystemChickenBatchesSeparatelyFromCustomerOrders() throws Exception {
        login("/kitchen", "KITCHEN");
        var summary = new ChickenPrepService.Summary(true, 6, 6, 4, 2, 0, 0, 0, 9, 60,
            LocalDateTime.of(2026, 11, 12, 12, 0), List.of());
        when(chickenPrepService.summary()).thenReturn(summary);
        when(chickenPrepService.start(7L)).thenReturn(summary);
        mvc.perform(get("/api/kitchen/chicken-prep").session(session))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.targetQty").value(6))
            .andExpect(jsonPath("$.readyQty").value(4));
        mvc.perform(patch("/api/kitchen/chicken-prep/7/start").with(csrfFrom("/kitchen")))
            .andExpect(status().isOk());
        verify(chickenPrepService).start(7L);
    }

    @Test
    void customerAndStaffCanSubmitFromTheirOwnCarts() throws Exception {
        var customer = csrfFrom("/customer/cart");
        login("/admin", "SYSTEM_ADMIN");
        var admin = csrfFrom("/admin/orders/cart");
        String order = """
            {"table":"01","guestCount":2,"orderMethod":"SELF",
             "items":[{"code":"2101","name":"Doria","price":300,"qty":1}]}
            """;
        when(orderService.createOrder(any())).thenReturn(
            new OrderDto(1L, "01", 2, "WAITING", "SELF", LocalDateTime.now(), List.of()));
        mvc.perform(post("/api/orders").with(customer).contentType("application/json").content(order))
            .andExpect(status().isOk()).andExpect(jsonPath("$.id").value(1));
        mvc.perform(post("/api/admin/orders").with(customer).contentType("application/json").content(order))
            .andExpect(status().isForbidden());
        mvc.perform(post("/api/admin/orders").with(admin).contentType("application/json")
                .content(order.replace("SELF", "STAFF")))
            .andExpect(status().isOk()).andExpect(jsonPath("$.id").value(1));
    }

    @Test
    void keepsOrderValidationAndIndividualCancellation() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        mvc.perform(post("/api/orders").with(csrfFrom("/customer/cart")).contentType("application/json").content("""
            {"table":"01","guestCount":0,"orderMethod":"SELF",
             "items":[{"code":"2101","name":"Doria","price":300,"qty":1}]}
            """)).andExpect(status().isBadRequest());
        mvc.perform(patch("/api/orders/1/items/2/cancel-one").with(csrfFrom("/customer/cart")))
            .andExpect(status().isForbidden());
        mvc.perform(patch("/api/orders/1/items/2/cancel-one").with(csrfFrom("/admin/orders/cart")))
            .andExpect(status().isOk());
        verify(orderService).cancelOneItem(1L, 2L);
    }

    @Test
    void acceptsTheTwoStageKitchenWorkflow() throws Exception {
        login("/kitchen", "KITCHEN");
        mvc.perform(patch("/api/kitchen/order-items/7").with(csrfFrom("/kitchen"))
                .contentType("application/json")
                .content("{\"status\":\"KITCHEN_READY\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ok").value(true));
        mvc.perform(patch("/api/kitchen/order-items/7").with(csrfFrom("/kitchen"))
                .contentType("application/json")
                .content("{\"status\":\"FLOOR_PICKED\",\"served\":true}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ok").value(true));

        verify(orderService).updateItemStatus(7L, new StatusUpdateRequest("KITCHEN_READY", null));
        verify(orderService).updateItemStatus(7L, new StatusUpdateRequest("FLOOR_PICKED", true));
    }

    @Test
    void rejectsMenuCodesAndPricesOutsideTheNativeNumberTypes() throws Exception {
        mvc.perform(post("/api/orders").with(csrfFrom("/customer/cart")).contentType("application/json").content("""
            {"table":"01","guestCount":2,"orderMethod":"SELF",
             "items":[{"code":"not-a-number","name":"Doria","price":300,"qty":1}]}
            """)).andExpect(status().isBadRequest());
        mvc.perform(post("/api/orders").with(csrfFrom("/customer/cart")).contentType("application/json").content("""
            {"table":"01","guestCount":2,"orderMethod":"SELF",
             "items":[{"code":"2101","name":"Doria","price":100000000,"qty":1}]}
            """)).andExpect(status().isBadRequest());
    }

    @Test
    void rendersAssetsAndNavigationWithinTheContextPath() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        mvc.perform(get("/lossavoid/customer/table").session(session).contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(content().string(containsString("content=\"/lossavoid/\"")))
            .andExpect(content().string(containsString("src=\"/lossavoid/js/app-path.js\"")))
            .andExpect(content().string(containsString("href=\"/lossavoid/css/customer.css\"")))
            .andExpect(content().string(not(containsString("<<<<<<<"))));
        mvc.perform(get("/lossavoid/admin/staff/register").session(session).contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(xpath("//*[@id='staff-reg-code']").exists())
            .andExpect(xpath("//input[@type='password']").doesNotExist())
            .andExpect(content().string(not(containsString("<<<<<<<"))));
    }

    @Test
    void menuImageUrlsIncludeTheContextPath() throws Exception {
        when(menuRepository.findAll()).thenReturn(List.of(new MenuDto(
            "2101", "Doria", 300, "rice", "kitchen", 6, 8, "Baked rice",
            "/images/2101.png", 10, false, List.of("milk"))));
        mvc.perform(get("/lossavoid/api/menus").session(session).contextPath("/lossavoid"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].leadTime").value(8))
            .andExpect(jsonPath("$[0].description").value("Baked rice"))
            .andExpect(jsonPath("$[0].imageUrl").value("/lossavoid/images/2101.png"));
    }

    @Test
    void keepsObsoleteAuthenticationRoutesDisabled() throws Exception {
        for (String path : List.of("/staff/login", "/staff/logout", "/logout.html", "/api/auth/me")) {
            mvc.perform(get("/lossavoid" + path).session(session).contextPath("/lossavoid"))
                .andExpect(status().isNotFound()).andExpect(header().doesNotExist("WWW-Authenticate"));
        }
        mvc.perform(post("/api/auth/logout").with(csrfFrom("/customer/cart"))).andExpect(status().isNotFound());
    }

    @Test
    void preservesTheRegistrationConfirmationRoute() throws Exception {
        login("/admin", "SYSTEM_ADMIN");
        mvc.perform(get("/admin/staff/confirm").session(session))
            .andExpect(status().isOk()).andExpect(view().name("customer/staff-confirm"));
    }
}
