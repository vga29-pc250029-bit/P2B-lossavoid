package jp.co.lossvoid.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.security.authentication.ProviderManager;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.AndRequestMatcher;
import jp.co.lossvoid.bean.StaffDto;
import jp.co.lossvoid.repository.StaffRepository;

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
    public UserDetailsService userDetailsService(PasswordEncoder encoder, StaffRepository staffRepository) {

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
        return username -> {
            if (!StaffDto.MASTER.code().equalsIgnoreCase(username)) {
                return manager.loadUserByUsername(username);
            }
            String hash = staffRepository.findMasterPasswordHash()
                .orElseThrow(() -> new UsernameNotFoundException("管理者アカウントが無効です"));
            return User.withUsername(StaffDto.MASTER.code())
                .password(hash)
                .roles(StaffDto.MASTER.role())
                .build();
        };
    }

    // ログインとログアウトの設定
    // 認証とCSRFを画面別に保存し、同じブラウザーでも互いのログイン状態を変更しない。
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http)
    @Order(1)
    public SecurityFilterChain adminChain(HttpSecurity http, UserDetailsService users, PasswordEncoder encoder)
            throws Exception {
        var session = sessionFor("SYSTEM_ADMIN");
        // 設備APIは共用。管理者のログインがなければ、次のKDS側で認証する。
        var equipment = PathPatternRequestMatcher.withDefaults().matcher("/api/kitchen/equipment");
        http.securityMatchers(paths -> paths
            .requestMatchers("/admin/**", "/admin.html", "/Order.html", "/api/staff/**")
            .requestMatchers(new AndRequestMatcher(equipment, session::containsContext)));
        return roleChain(http, users, encoder, session, "/admin", "SYSTEM_ADMIN");
    }

        http
            .authorizeHttpRequests(auth -> auth





    @Bean
    @Order(2)
    public SecurityFilterChain kitchenChain(HttpSecurity http, UserDetailsService users, PasswordEncoder encoder)
            throws Exception {
        http.securityMatcher("/kitchen/**", "/kitchen.html", "/scheduler-simulator.html", "/api/kitchen/**");
        return roleChain(http, users, encoder, sessionFor("KITCHEN"), "/kitchen", "KITCHEN");
    }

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
    private HttpSessionSecurityContextRepository sessionFor(String role) {
        var session = new HttpSessionSecurityContextRepository();
        session.setSpringSecurityContextKey("LOSSAVOID_CONTEXT_" + role);
        return session;
    }
                })

                // ログイン失敗後の移動先
                .failureHandler((request, response, exception) -> {
    private SecurityFilterChain roleChain(HttpSecurity http, UserDetailsService users, PasswordEncoder encoder,
            HttpSessionSecurityContextRepository session, String home, String role) throws Exception {
        String login = home + "/login";
        var csrfTokens = new HttpSessionCsrfTokenRepository();
        csrfTokens.setSessionAttributeName("LOSSAVOID_CSRF_" + role);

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
        // 別の画面用のIDは認証の時点で拒否し、権限違いの状態をセッションに残さない。
        var provider = new DaoAuthenticationProvider(username -> {
            var user = users.loadUserByUsername(username);
            if (user.getAuthorities().stream().noneMatch(a -> ("ROLE_" + role).equals(a.getAuthority()))) {
                throw new UsernameNotFoundException("この画面のアカウントではありません");
            }
                })
            return user;
        });
        provider.setPasswordEncoder(encoder);

                .permitAll()
            )

            // ログアウト設定
        return http
            .authenticationManager(new ProviderManager(provider))
            .securityContext(context -> context.securityContextRepository(session))
            .csrf(csrf -> csrf.csrfTokenRepository(csrfTokens))
            .requestCache(cache -> cache.disable())
            .authorizeHttpRequests(auth -> auth
                .requestMatchers(login).permitAll()
                .anyRequest().hasRole(role))
            .formLogin(form -> form
                .loginPage(login)
                .loginProcessingUrl(login)
                .defaultSuccessUrl(home, true)
                .failureUrl(login + "?error"))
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
                .logoutUrl(home + "/logout")
                .logoutSuccessUrl(login + "?logout")
                .invalidateHttpSession(false)
                .clearAuthentication(true))
            .build();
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
    // お客様の注文・共通リソースは独立した設定にし、共通ログアウトで全画面を解除しない。
    @Bean
    @Order(3)
    public SecurityFilterChain publicChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(auth -> auth.anyRequest().permitAll())
            .logout(logout -> logout.disable())
            .build();
    }
}
}
