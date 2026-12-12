package io.github.leonidan1988.omronbp.cgm;

import java.util.List;
import java.util.function.Supplier;

/** Android SQLite in production, SQLite JDBC for the same statements in host tests. */
interface CgmSql extends AutoCloseable {
    <T> T transaction(Supplier<T> operation);
    void exec(String sql, Object... args);
    List<String[]> rows(String sql, Object... args);
    @Override void close();

    default String[] one(String sql, Object... args) {
        List<String[]> result = rows(sql, args);
        if (result.size() > 1) throw new IllegalStateException("Ambiguous CGM record");
        return result.isEmpty() ? null : result.get(0);
    }
}
