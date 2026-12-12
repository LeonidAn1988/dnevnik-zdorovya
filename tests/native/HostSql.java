package io.github.leonidan1988.omronbp.cgm;

import java.sql.*;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/** Runs exactly the native schema and queries on file-backed SQLite, including Android's string query arguments. */
final class HostSql implements CgmSql {
    private final Connection connection;
    String failOn;
    Runnable afterCommit;

    HostSql(String file) {
        try {
            Class.forName("org.sqlite.JDBC");
            connection = DriverManager.getConnection("jdbc:sqlite:" + file);
        } catch (ClassNotFoundException | SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override public <T> T transaction(Supplier<T> operation) {
        try {
            connection.setAutoCommit(false);
            T result;
            try {
                result = operation.get();
                connection.commit();
            } catch (RuntimeException | Error failure) {
                connection.rollback();
                throw failure;
            } finally {
                connection.setAutoCommit(true);
            }
            if (afterCommit != null) {
                Runnable callback = afterCommit;
                afterCommit = null;
                callback.run();
            }
            return result;
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override public void exec(String sql, Object... args) {
        if (failOn != null && sql.startsWith(failOn)) {
            failOn = null;
            throw new IllegalStateException("Injected failure");
        }
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) statement.setObject(i + 1, args[i]);
            statement.execute();
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override public List<String[]> rows(String sql, Object... args) {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) statement.setString(i + 1, args[i].toString());
            List<String[]> rows = new ArrayList<>();
            try (ResultSet cursor = statement.executeQuery()) {
                int n = cursor.getMetaData().getColumnCount();
                while (cursor.next()) {
                    String[] row = new String[n];
                    for (int i = 0; i < n; i++) row[i] = cursor.getString(i + 1);
                    rows.add(row);
                }
            }
            return rows;
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override public void close() {
        try { connection.close(); }
        catch (SQLException e) { throw new IllegalStateException(e); }
    }
}
