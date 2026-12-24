package io.github.leonidan1988.omronbp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Reconcile scheduling only. Never open the diary from a broadcast. */
public final class AccountJobReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        PendingResult result = goAsync();
        AccountJobStore.restore(context, true, result::finish);
    }
}
