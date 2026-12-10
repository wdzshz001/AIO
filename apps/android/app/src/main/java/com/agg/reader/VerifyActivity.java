package com.agg.reader;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** 站点验证窗口：和主 WebView 共用 CookieManager，完成后返回即可。 */
public class VerifyActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView v = new WebView(this);
        WebSettings s = v.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUserAgentString(NativeAgg.UA);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, true);
        v.setWebViewClient(new WebViewClient());
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.addView(v, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        Button done = new Button(this);
        done.setText("完成验证");
        done.setGravity(Gravity.CENTER);
        done.setOnClickListener(x -> {
            // 站点生成原文章节可能很慢，不能把“正文已渲染”作为完成验证的前提。
            // 验证完成后立刻返回，由源直接请求 readchapter；失败会显示错误而不是卡死。
            CookieManager.getInstance().setCookie(
                    "https://sangtacviet.pro", "cookieenabled=true; path=/");
            CookieManager.getInstance().flush();
            setResult(RESULT_OK);
            finish();
        });
        layout.addView(done, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(layout);
        String url = getIntent().getStringExtra("url");
        v.loadUrl(url == null ? "about:blank" : url);
    }

    @Override
    public void onBackPressed() {
        setResult(RESULT_CANCELED);
        finish();
    }
}
