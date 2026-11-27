package com.deepblue.yd_jz.shortcut;
import java.math.BigDecimal;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class BookCurrencyService implements ApplicationRunner {
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final String configured;
    private volatile boolean initialized=false;
    public BookCurrencyService(JdbcTemplate jdbc,PlatformTransactionManager manager,@Value("${ledger.currency:CNY}") String configured) {
        if(!List.of("CNY","JPY").contains(configured))throw new IllegalArgumentException("账本币种配置无效");
        this.jdbc=jdbc;this.configured=configured;this.transaction=new TransactionTemplate(manager);
    }
    public void run(ApplicationArguments arguments) { initialize(); }
    private synchronized void initialize() {
        if(initialized)return;
        transaction.execute(status->{
            List<String> values=jdbc.queryForList("SELECT currency FROM book_profile WHERE id=1 FOR UPDATE",String.class);
            if(values.isEmpty()) {
                int populated=jdbc.queryForObject("SELECT (SELECT COUNT(*) FROM account)+(SELECT COUNT(*) FROM flow)",Integer.class);
                String initial=populated>0?"CNY":configured;
                if(!initial.equals(configured))throw new IllegalStateException("已有人民币金额不能直接改成日元，请使用独立账本");
                jdbc.update("INSERT INTO book_profile(id,currency) VALUES(1,?) ON DUPLICATE KEY UPDATE id=id",initial);
            }
            return null;
        });
        initialized=true;currency();
    }
    public String currency() {
        if(!initialized)initialize();
        String saved=jdbc.queryForObject("SELECT currency FROM book_profile WHERE id=1",String.class);
        if(!configured.equals(saved))throw new IllegalStateException("账本币种不匹配，不能重新解释已有金额");
        return saved;
    }
    public void validateAmount(String value) {
        if(!currency().equals("JPY"))return;
        try {
            if(value==null||new BigDecimal(value.trim()).stripTrailingZeros().scale()>0)throw new IllegalArgumentException();
        } catch(Exception error) {throw new IllegalArgumentException("日元金额必须是整日元，不会自动四舍五入");}
    }
}
