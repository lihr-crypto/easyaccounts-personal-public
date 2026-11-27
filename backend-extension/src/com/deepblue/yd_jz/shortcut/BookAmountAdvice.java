package com.deepblue.yd_jz.shortcut;
import com.deepblue.yd_jz.dto.FlowAddRequestDto;
import com.deepblue.yd_jz.dto.AccountRequestDto;
import java.lang.reflect.Type;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpInputMessage;
import org.springframework.http.converter.HttpMessageConverter;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.servlet.mvc.method.annotation.RequestBodyAdviceAdapter;

@ControllerAdvice
public class BookAmountAdvice extends RequestBodyAdviceAdapter {
    private final BookCurrencyService currency;
    public BookAmountAdvice(BookCurrencyService currency){this.currency=currency;}
    @Override public boolean supports(MethodParameter method,Type type,Class<? extends HttpMessageConverter<?>> converter) {
        return type==FlowAddRequestDto.class||type==AccountRequestDto.class;
    }
    @Override public Object afterBodyRead(Object body,HttpInputMessage input,MethodParameter method,Type type,Class<? extends HttpMessageConverter<?>> converter) {
        if(body instanceof FlowAddRequestDto flow)currency.validateAmount(flow.getMoney());
        if(body instanceof AccountRequestDto account){
            currency.validateAmount(account.getMoney());
            if(account.getExemptMoney()!=null&&!account.getExemptMoney().isBlank())currency.validateAmount(account.getExemptMoney());
        }
        return body;
    }
}
