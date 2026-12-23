package jp.co.lossvoid.controller.kitchen;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class KitchenLoginController {

    // Kitchen Login画面を表示する
    @GetMapping("/kitchen/login")
    public String login() {
        return "kitchen/login";
    }
}