package com.deepblue.yd_jz.shortcut;

import com.deepblue.yd_jz.dto.BaseDto;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.*;

/** Read-only snapshot for the personal dashboard; no ledger changes or default account selection. */
@RestController
@RequestMapping("/personal")
public class PersonalOverviewController {
    private final JdbcTemplate jdbc;
    private final TransactionTemplate read;
    private final BookCurrencyService currency;
    public PersonalOverviewController(JdbcTemplate jdbc, PlatformTransactionManager manager,BookCurrencyService currency) {
        this.jdbc = jdbc;
        this.currency=currency;
        read = new TransactionTemplate(manager);
        read.setReadOnly(true);
        read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }
    @GetMapping("/overview/{month}")
    public ResponseEntity<BaseDto<Map<String,Object>>> overview(@PathVariable("month") String month) {
        if (!month.matches("(19|20)[0-9]{2}-(0[1-9]|1[0-2])"))
            return ResponseEntity.badRequest().body(BaseDto.setErrorBean("月份无效", 400));
        try {
            YearMonth period = YearMonth.parse(month);
            Map<String,Object> result = read.execute(status -> snapshot(period));
            BaseDto<Map<String,Object>> body = BaseDto.setSuccessBean(); body.setData(result);
            return ResponseEntity.ok(body);
        } catch (Exception error) {
            return ResponseEntity.status(500).body(BaseDto.setErrorBean("暂时无法读取资产与预算统计",500));
        }
    }
    private Map<String,Object> snapshot(YearMonth period) {
        List<Map<String,Object>> accounts = new ArrayList<>();
        BigDecimal assets = BigDecimal.ZERO, debts = BigDecimal.ZERO, exempt = BigDecimal.ZERO;
        for (Map<String,Object> row : jdbc.queryForList("SELECT id,a_name,account_type,money,exempt_money FROM account WHERE COALESCE(disable,0)=0 ORDER BY id")) {
            BigDecimal balance = decimal(row.get("money")), exception = decimal(row.get("exempt_money"));
            if (balance.signum() >= 0) assets = assets.add(balance); else debts = debts.subtract(balance);
            exempt = exempt.add(exception);
            accounts.add(Map.of("id",row.get("id"),"name",row.get("a_name"),"account_type",row.get("account_type"),
                    "balance",amount(balance),"exempt_amount",amount(exception)));
        }
        String start = period.atDay(1).toString(), end = period.plusMonths(1).atDay(1).toString();
        List<Map<String,Object>> groups = jdbc.queryForList("SELECT f.type_id,COALESCE(t.t_name,'未分类') AS name,a.handle,"
                + "COALESCE(f.exempt,0) AS exempt,COALESCE(t.analysis_disable,0) AS analysis_disabled,"
                + "SUM(CAST(f.money AS DECIMAL(20,2))) AS amount,COUNT(*) AS count FROM flow f "
                + "JOIN action a ON a.id=f.action_id LEFT JOIN type t ON t.id=f.type_id "
                + "WHERE f.f_date>=? AND f.f_date<? AND COALESCE(f.f_disable,0)=0 "
                + "GROUP BY f.type_id,t.t_name,a.handle,f.exempt,t.analysis_disable ORDER BY f.type_id", start,end);
        BigDecimal income = BigDecimal.ZERO, expense = BigDecimal.ZERO;
        int ignored = 0, counted = 0;
        Map<Integer,Map<String,Object>> categories = new LinkedHashMap<>();
        for (Map<String,Object> row : groups) {
            int handle = ((Number)row.get("handle")).intValue(), count = ((Number)row.get("count")).intValue();
            if (handle == 2 || truthy(row.get("exempt")) || truthy(row.get("analysis_disabled"))) { ignored += count; continue; }
            BigDecimal value = decimal(row.get("amount"));
            if (handle == 0) income = income.add(value);
            else if (handle == 1) {
                expense = expense.add(value);
                int id = ((Number)row.get("type_id")).intValue();
                Map<String,Object> category = categories.computeIfAbsent(id, key -> new LinkedHashMap<>(Map.of("id",id,"name",row.get("name"),"spent","0.00","count",0)));
                category.put("spent",amount(decimal(category.get("spent")).add(value)));
                category.put("count",((Number)category.get("count")).intValue()+count);
            } else { ignored += count; continue; }
            counted += count;
        }
        Map<String,Object> result = new LinkedHashMap<>();
        result.put("month",period.toString()); result.put("currency",currency.currency()); result.put("accounts",accounts);
        result.put("assets",amount(assets)); result.put("liabilities",amount(debts));
        result.put("net_balance",amount(assets.subtract(debts))); result.put("exempt_amount",amount(exempt));
        result.put("legacy_net_asset",amount(assets.subtract(debts).subtract(exempt)));
        result.put("income",amount(income)); result.put("spent",amount(expense));
        result.put("surplus",amount(income.subtract(expense)));
        result.put("counted_transactions",counted); result.put("excluded_transactions",ignored);
        result.put("categories",new ArrayList<>(categories.values()));
        return result;
    }
    private static BigDecimal decimal(Object value) { return value==null || value.toString().isBlank()?BigDecimal.ZERO:new BigDecimal(value.toString()); }
    private static String amount(BigDecimal value) { return value.setScale(2).toPlainString(); }
    private static boolean truthy(Object value) { return Boolean.TRUE.equals(value) || value instanceof Number && ((Number)value).intValue()!=0; }
}
