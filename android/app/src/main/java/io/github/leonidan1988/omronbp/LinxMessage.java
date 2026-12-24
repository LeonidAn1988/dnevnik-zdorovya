package io.github.leonidan1988.omronbp;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only an echo of what the source published. No inferred measurement time,
 * unit conversion, interpretation of glucose limits or generated alarms. */
record LinxMessage(String alert, double value, String unit) {
    private static final Pattern VALUE = Pattern.compile(
            "(?:(?:glucose|current glucose|глюкоза|уровень глюкозы|сахар) *: *)?" +
            "(?:(?:[↗→↘↑↓]️?) *)?(0|[1-9][0-9]{0,2})([.,][0-9]{1,2})? *" +
            "(mmol/l|ммоль/л|mg/dl|мг/дл)(?: *[↗→↘↑↓]️?)?");

    private static String text(CharSequence source) {
        if (source == null) return "";
        if (source.length() > 100) return null;
        return source.toString().replace('\u00a0', ' ').replace('\u202f', ' ')
                .replace('\u2060', ' ').trim().toLowerCase(Locale.ROOT);
    }

    private static boolean empty(String s) {
        return s.isEmpty() || s.equals("linx") || s.equals("linx cgm");
    }

    static LinxMessage parse(CharSequence heading, CharSequence content, CharSequence expanded) {
        String title = text(heading), body = text(content), full = text(expanded);
        if (title == null || body == null || full == null) return null;
        if (body.isEmpty()) body = full;
        if (!full.isEmpty() && !full.equals(body)) return null;
        // A second line may instead describe an alarm limit, the previous
        // reading, another person or a different device. Never combine fields.
        if (!empty(title) && !empty(body) && !body.equals(title)) return null;
        String s = empty(title) ? body : title;
        String alert = switch (s) {
            case "low glucose alert", "low bg alert", "urgent low glucose alert", "urgent low bg alert",
                 "низкий уровень глюкозы", "низкий уровень сахара", "низкая глюкоза" -> "low";
            case "high glucose alert", "high bg alert", "высокий уровень глюкозы",
                 "высокий уровень сахара", "высокая глюкоза" -> "high";
            case "signal lost", "signal loss", "signal loss alert", "sensor signal lost",
                 "сигнал потерян", "потеря сигнала", "потеря сигнала датчика" -> "signal";
            default -> null;
        };
        if (alert != null) return new LinxMessage(alert, 0, "");
        Matcher match = VALUE.matcher(s);
        if (!match.matches()) return null;
        boolean mg = match.group(3).equals("mg/dl") || match.group(3).equals("мг/дл");
        if (mg && match.group(2) != null) return null;
        String decimals = match.group(2) == null ? "" : "." + match.group(2).substring(1);
        double value = Double.parseDouble(match.group(1) + decimals);
        if (value <= 0 || !mg && value >= 100) return null;
        return new LinxMessage("none", value, mg ? "mg/dL" : "mmol/L");
    }
}
