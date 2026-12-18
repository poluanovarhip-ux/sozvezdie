package app.sozvezdie.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.Build;

public class FocusAlarm extends BroadcastReceiver {
    @Override public void onReceive(Context context,Intent intent) {
        if(Build.VERSION.SDK_INT>=33 && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)return;
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("focus","Таймер фокуса",NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open=PendingIntent.getActivity(context,0,new Intent(context,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
        manager.notify(1,new Notification.Builder(context,"focus").setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Время вышло").setContentText("Отметь результат в Созвездии")
            .setContentIntent(open).setAutoCancel(true).build());
    }
}
