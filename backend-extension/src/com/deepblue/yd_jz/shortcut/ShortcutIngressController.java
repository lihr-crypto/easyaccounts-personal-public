package com.deepblue.yd_jz.shortcut;

import com.deepblue.yd_jz.dto.BaseDto;
import com.deepblue.yd_jz.dto.FlowAddRequestDto;
import com.deepblue.yd_jz.service.FlowService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.util.*;

/** Atomic, idempotent ingress for confirmed shortcut drafts. */
@RestController
@RequestMapping("/flow")
public class ShortcutIngressController {
    private final JdbcTemplate jdbc;
    private final FlowService flows;
    private final ObjectMapper mapper;
    private final TransactionTemplate transaction;
    private final BookCurrencyService currency;

    public ShortcutIngressController(JdbcTemplate jdbc, FlowService flows,
                                     ObjectMapper mapper, PlatformTransactionManager manager,BookCurrencyService currency) {
        this.jdbc = jdbc;
        this.flows = flows;
        this.mapper = mapper;
        this.currency=currency;
        this.transaction = new TransactionTemplate(manager);
        // Subsequent JPA reads must see the balance protected by the JDBC row lock.
        this.transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    }

    public record Submission(String requestId, FlowAddRequestDto flow) {}
    public record Result(int flowId, boolean duplicate, boolean deleted) {}

    @PostMapping("/addExternalFlow")
    public ResponseEntity<BaseDto<Result>> submit(@RequestBody Submission submission) {
        try {
            require(submission != null && submission.requestId() != null
                    && submission.requestId().matches("[A-Za-z0-9_-]{8,64}"), "提交编号无效");
            FlowAddRequestDto flow = normalize(submission.flow());
            String hash = payloadHash(flow);
            Result result = transaction.execute(status -> {
                jdbc.update("INSERT INTO shortcut_request(request_id,payload_hash) VALUES (?,?) "
                                + "ON DUPLICATE KEY UPDATE request_id=request_id", submission.requestId(), hash);
                Map<String, Object> saved = jdbc.queryForMap(
                        "SELECT payload_hash,flow_id FROM shortcut_request WHERE request_id=? FOR UPDATE",
                        submission.requestId());
                if (!hash.equals(saved.get("payload_hash"))) throw new Rejected(409, "同一提交编号不能用于不同账目");
                Number savedId = (Number) saved.get("flow_id");
                if (savedId != null) {
                    int count = jdbc.queryForObject("SELECT COUNT(*) FROM flow WHERE id=?", Integer.class, savedId.intValue());
                    return new Result(savedId.intValue(), true, count == 0);
                }
                validateAndLock(flow);
                try {
                    int id = flows.doAddFlow(flow);
                    jdbc.update("UPDATE shortcut_request SET flow_id=? WHERE request_id=?", id, submission.requestId());
                    return new Result(id, false, false);
                } catch (Exception error) {
                    throw new IllegalStateException("流水提交失败", error);
                }
            });
            BaseDto<Result> response = BaseDto.setSuccessBean();
            response.setData(result);
            return ResponseEntity.ok(response);
        } catch (Rejected error) {
            return ResponseEntity.status(error.status).body(BaseDto.setErrorBean(error.getMessage(), error.status));
        } catch (Exception error) {
            // An uncertain response may be retried with the same requestId.
            return ResponseEntity.status(500).body(BaseDto.setErrorBean("保存未完成，请用同一草稿重试", 500));
        }
    }

    private FlowAddRequestDto normalize(FlowAddRequestDto flow) {
        require(flow != null, "缺少账目");
        try {
            require(flow.getMoney() != null && flow.getMoney().matches("[0-9]{1,10}(\\.[0-9]{1,2})?"), "金额必须是正数，最多两位小数");
            BigDecimal amount = new BigDecimal(flow.getMoney()).setScale(2, RoundingMode.UNNECESSARY);
            require(amount.signum() > 0, "金额必须大于零");
            currency.validateAmount(flow.getMoney());
            flow.setMoney(amount.toPlainString());
            LocalDate.parse(flow.getfDate());
        } catch (Rejected error) { throw error; }
        catch (IllegalArgumentException error) {throw new Rejected(400,error.getMessage()==null?"金额或交易日期无效":error.getMessage());}
        catch (Exception error) { throw new Rejected(400, "金额或交易日期无效"); }
        String note = flow.getNote() == null ? "" : flow.getNote().trim();
        require(note.length() <= 100, "商户与备注合计不能超过 100 字，请缩短说明");
        require(flow.getImages() == null || flow.getImages().isEmpty(), "该入口不接受附件路径");
        flow.setNote(note);
        flow.setFrom("Shortcut");
        flow.setImages(Collections.emptyList());
        flow.setCollect(false);
        return flow;
    }

    private void validateAndLock(FlowAddRequestDto flow) {
        List<Map<String, Object>> actions = jdbc.queryForList("SELECT handle FROM action WHERE id=?", flow.getActionId());
        require(actions.size() == 1, "收支操作不存在");
        int handle = ((Number) actions.get(0).get("handle")).intValue();
        require(handle >= 0 && handle <= 2, "收支操作无效");
        require(flow.getAccountId() > 0, "请选择付款账户");
        if (handle == 2) {
            require(flow.getAccountToId() > 0 && flow.getAccountToId() != flow.getAccountId(), "请选择不同的转入账户");
        } else {
            require(flow.getAccountToId() == 0, "普通收支不应包含转入账户");
        }
        List<Map<String, Object>> types = jdbc.queryForList(
                "SELECT id,parent,action_id,t_disable,archive FROM type WHERE id=?", flow.getTypeId());
        require(types.size() == 1, "分类不存在");
        Map<String, Object> type = types.get(0);
        require(!truthy(type.get("t_disable")) && !truthy(type.get("archive")), "分类已停用或归档");
        int children = jdbc.queryForObject("SELECT COUNT(*) FROM type WHERE parent=?", Integer.class, flow.getTypeId());
        require(children == 0, "请选择具体的子分类");
        for (int depth = 0; depth < 10; depth++) {
            Number action = (Number) type.get("action_id");
            if (action != null) {
                require(action.intValue() == flow.getActionId(), "分类与收支操作不匹配");
                break;
            }
            Number parent = (Number) type.get("parent");
            if (parent == null || parent.intValue() < 0) break;
            List<Map<String, Object>> parents = jdbc.queryForList("SELECT parent,action_id FROM type WHERE id=?", parent.intValue());
            require(parents.size() == 1, "分类层级无效");
            type = parents.get(0);
            require(depth < 9, "分类层级无效");
        }
        // Stable ordering prevents opposing transfers from acquiring locks in reverse order.
        SortedSet<Integer> ids = new TreeSet<>();
        ids.add(flow.getAccountId());
        if (handle == 2) ids.add(flow.getAccountToId());
        for (int id : ids) {
            List<Integer> found = jdbc.queryForList("SELECT id FROM account WHERE id=? AND disable=0 FOR UPDATE", Integer.class, id);
            require(found.size() == 1, "账户不存在或已停用");
        }
    }

    private String payloadHash(FlowAddRequestDto flow) throws Exception {
        String canonical = mapper.writeValueAsString(List.of(flow.getMoney(), flow.getfDate(), flow.getActionId(),
                flow.getAccountId(), flow.getAccountToId(), flow.getTypeId(), flow.getNote()));
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.UTF_8)));
    }

    private static boolean truthy(Object value) {
        return Boolean.TRUE.equals(value) || value instanceof Number && ((Number) value).intValue() != 0;
    }
    private static void require(boolean condition, String message) {
        if (!condition) throw new Rejected(400, message);
    }
    private static class Rejected extends RuntimeException {
        final int status;
        Rejected(int status, String message) { super(message); this.status = status; }
    }
}
