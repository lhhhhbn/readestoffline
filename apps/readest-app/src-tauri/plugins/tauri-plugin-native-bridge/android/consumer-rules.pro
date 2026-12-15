# Keep WebView @JavascriptInterface bridge methods used by the in-app browser autofill script.
-keepclassmembers class com.readest.native_bridge.WebBrowserController$AutofillBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
