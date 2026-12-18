package app.sozvezdie.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.util.*;

public class MainActivity extends Activity {
    private static final String BASE = "https://sozvezdie-production.up.railway.app";
    private static final String HOME = BASE + "/android-local/index.html";
    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private long scheduled = -1;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v,i)->{
                Insets p=i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(p.left,p.top,p.right,p.bottom);
                return WindowInsets.CONSUMED;
            });
            root.requestApplyInsets();
        }
        web.setBackgroundColor(0xff090b12);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) {
                String url=r.getUrl().toString();
                if (HOME.equals(url) && r.isForMainFrame()) return false;
                if (r.isForMainFrame() && (url.equals("https://t.me/sozvezdieap_bot") ||
                        url.equals(BASE+"/privacy") || url.equals(BASE+"/terms"))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW,r.getUrl())); }
                    catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this,"Открой @sozvezdieap_bot в Telegram",Toast.LENGTH_LONG).show(); }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView w, WebResourceRequest r) {
                String url=r.getUrl().toString();
                if (!r.isForMainFrame() && r.getMethod().equals("POST") &&
                        url.matches(BASE.replace(".","\\.")+"/api/(state|sub|mentor|android/login|android/logout)")) return null;
                try {
                    if (url.equals(HOME) && r.isForMainFrame())
                        return new WebResourceResponse("text/html","UTF-8",200,"OK",
                            Collections.singletonMap("Content-Security-Policy","default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"),
                            getAssets().open("index.html"));
                    if (!r.isForMainFrame() && url.equals(BASE+"/brand.css"))
                        return new WebResourceResponse("text/css","UTF-8",getAssets().open("brand.css"));
                    if (!r.isForMainFrame() && url.equals(BASE+"/logo.svg"))
                        return new WebResourceResponse("image/svg+xml","UTF-8",getAssets().open("logo.svg"));
                    if (!r.isForMainFrame() && (url.equals(BASE+"/fflate.js") || url.equals(BASE+"/mobile.js")))
                        return new WebResourceResponse("application/javascript","UTF-8",getAssets().open(r.getUrl().getLastPathSegment()));
                } catch(IOException ignored) {}
                return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",null,null);
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params) {
                if(chooser!=null)chooser.onReceiveValue(null);
                chooser=callback;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try { startActivityForResult(pick,10); }
                catch(ActivityNotFoundException e){ chooser=null; return false; }
                return true;
            }
        });
        web.addJavascriptInterface(new FocusBridge(),"FocusBridge");
        web.loadUrl(HOME);
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request==10 && chooser!=null) {
            Uri uri=result==RESULT_OK && data!=null ? data.getData():null;
            chooser.onReceiveValue(uri!=null && "content".equals(uri.getScheme())?new Uri[]{uri}:null);
            chooser=null;
        }
    }

    public class FocusBridge {
        @JavascriptInterface public void schedule(long end) {
            runOnUiThread(()->{
                if(scheduled==end || isDestroyed() || end>System.currentTimeMillis()+86400000L)return;
                scheduled=end;
                AlarmManager alarms=getSystemService(AlarmManager.class);
                PendingIntent action=PendingIntent.getBroadcast(MainActivity.this,0,
                    new Intent(MainActivity.this,FocusAlarm.class),PendingIntent.FLAG_IMMUTABLE);
                alarms.cancel(action);
                if(end<=System.currentTimeMillis())return;
                if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},11);
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,end,action);
            });
        }
    }
    @Override public void onBackPressed(){
        web.evaluateJavascript("window.SozAndroid?.back() || false",result->{
            if(!"true".equals(result))moveTaskToBack(true);
        });
    }
    @Override protected void onDestroy(){
        web.destroy();
        super.onDestroy();
    }
}
