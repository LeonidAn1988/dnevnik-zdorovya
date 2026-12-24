package io.github.leonidan1988.omronbp;

import com.getcapacitor.BridgeActivity;
import io.github.leonidan1988.omronbp.cgm.CgmWakeReceiver;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        // Свои плагины регистрируются до создания моста, иначе к моменту
        // загрузки страницы их в нём не окажется.
        registerPlugin(SystemSettings.class);
        registerPlugin(BackupFile.class);
        registerPlugin(Updater.class);
        registerPlugin(OnlineBackground.class);
        registerPlugin(AccountSyncJobs.class);
        registerPlugin(LinxBridge.class);
        AccountJobService.visible(this);
        super.onCreate(savedInstanceState);
    }

    @Override public void onStart() {
        AccountJobService.visible(this);
        super.onStart();
    }

    @Override public void onStop() {
        super.onStop();
        AccountJobService.hidden(this);
    }

    @Override public void onDestroy() {
        AccountJobService.hidden(this);
        super.onDestroy();
    }

    @Override
    public void onResume() {
        super.onResume();
        CgmWakeReceiver.resumeIfConfigured(this);
    }
}
