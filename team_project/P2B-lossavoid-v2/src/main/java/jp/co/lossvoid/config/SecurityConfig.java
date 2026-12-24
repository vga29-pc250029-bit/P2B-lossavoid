package jp.co.lossvoid.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;

@Configuration
public class SecurityConfig {

    // パスワードを暗号化する
    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    // 管理者とKitchenのアカウントを設定する
    @Bean
    public UserDetailsService userDetailsService(PasswordEncoder encoder) {

        InMemoryUserDetailsManager manager =
                new InMemoryUserDetailsManager();

        // システム管理者
        manager.createUser(
            User.withUsername("lossavoid")
                .password(encoder.encode("Team"))
                .roles("SYSTEM_ADMIN")
                .build()
        );

        // Kitchen担当者
        manager.createUser(
            User.withUsername("kitchen")
                .password(encoder.encode("Kitchen123"))
                .roles("KITCHEN")
                .build()
        );

        return manager;
    }

    // ログインとログアウトの設定
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http)
            throws Exception {

        http
            // お客様の注文APIはCSRFチェックの対象外にする
            .csrf(csrf -> csrf
                .ignoringRequestMatchers("/api/orders")
            )

            .authorizeHttpRequests(auth -> auth

                // ログイン画面と共通ファイル
                .requestMatchers(
                    "/admin/login",
                    "/kitchen/login",
                    "/css/**",
                    "/js/**",
                    "/images/**"
                ).permitAll()

                // 管理者専用
                .requestMatchers("/admin/**")
                .hasRole("SYSTEM_ADMIN")

                // Kitchen専用
                .requestMatchers(
                    "/kitchen/**",
                    "/api/kitchen/**"
                ).hasRole("KITCHEN")

                .anyRequest().permitAll()
            )

            // ログイン設定
            .formLogin(form -> form
                .loginPage("/admin/login")
                .loginProcessingUrl("/login")

                // ログイン成功後の移動先
                .successHandler((request, response, authentication) -> {

                    boolean isKitchen =
                        authentication.getAuthorities().stream()
                            .anyMatch(a ->
                                a.getAuthority().equals("ROLE_KITCHEN"));

                    if (isKitchen) {
                        response.sendRedirect(
                            request.getContextPath() + "/kitchen"
                        );
                    } else {
                        response.sendRedirect(
                            request.getContextPath() + "/admin"
                        );
                    }
                })

                // ログイン失敗後の移動先
                .failureHandler((request, response, exception) -> {

                    String loginType =
                        request.getParameter("loginType");

                    if ("kitchen".equals(loginType)) {
                        response.sendRedirect(
                            request.getContextPath()
                            + "/kitchen/login?error"
                        );
                    } else {
                        response.sendRedirect(
                            request.getContextPath()
                            + "/admin/login?error"
                        );
                    }
                })

                .permitAll()
            )

            // ログアウト設定
            .logout(logout -> logout
                .logoutUrl("/logout")

                // ログアウト成功後の移動先
                .logoutSuccessHandler((request, response, authentication) -> {

                    String logoutType =
                        request.getParameter("logoutType");

                    if ("kitchen".equals(logoutType)) {
                        response.sendRedirect(
                            request.getContextPath()
                            + "/kitchen/login?logout"
                        );
                    } else {
                        response.sendRedirect(
                            request.getContextPath()
                            + "/admin/login?logout"
                        );
                    }
                })

                .invalidateHttpSession(true)
                .clearAuthentication(true)
                .deleteCookies("JSESSIONID")
                .permitAll()
            );

        // ブラウザのキャッシュを制御する
        http.headers(headers ->
            headers.cacheControl(cache -> {})
        );

        return http.build();
    }
}
