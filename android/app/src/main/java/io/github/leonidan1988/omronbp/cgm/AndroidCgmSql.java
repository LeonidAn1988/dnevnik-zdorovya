package io.github.leonidan1988.omronbp.cgm;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

final class AndroidCgmSql implements CgmSql {
    private final SQLiteDatabase db;

    static File location(Context context) {
        return new File(context.getNoBackupFilesDir(), "cgm-v1.db");
    }

    AndroidCgmSql(Context context) {
        db = SQLiteDatabase.openOrCreateDatabase(location(context), null);
    }

    @Override public <T> T transaction(Supplier<T> operation) {
        db.beginTransaction();
        try {
            T result = operation.get();
            db.setTransactionSuccessful();
            return result;
        } finally {
            db.endTransaction();
        }
    }

    @Override public void exec(String sql, Object... args) {
        if (args.length == 0) db.execSQL(sql);
        else db.execSQL(sql, args);
    }

    @Override public List<String[]> rows(String sql, Object... args) {
        String[] params = new String[args.length];
        for (int i = 0; i < args.length; i++) params[i] = args[i].toString();
        List<String[]> results = new ArrayList<>();
        try (Cursor cursor = db.rawQuery(sql, params)) {
            while (cursor.moveToNext()) {
                String[] row = new String[cursor.getColumnCount()];
                for (int i = 0; i < row.length; i++) row[i] = cursor.getString(i);
                results.add(row);
            }
        }
        return results;
    }

    @Override public void close() {
        db.close();
    }
}
