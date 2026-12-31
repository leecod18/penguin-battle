package vn.penguin;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@SpringBootApplication
public class Application {
    public static void main(String[] args) { SpringApplication.run(Application.class, args); }
    @Controller
    static class Spa {
        @GetMapping("/room/{code:[A-Za-z0-9]{6}}")
        public String room() { return "forward:/index.html"; }
    }
}
