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
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onResume() {
        super.onResume();
        CgmWakeReceiver.resumeIfConfigured(this);
    }
}
