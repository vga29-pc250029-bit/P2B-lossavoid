package jp.co.lossvoid.controller.admin;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class AdminLoginController {

    // 管理者ログイン画面を開く
    @GetMapping("/admin/login")
    public String login() {
        return "admin/login";
    }
}