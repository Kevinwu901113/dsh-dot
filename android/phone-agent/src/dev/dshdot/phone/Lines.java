package dev.dshdot.phone;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.regex.Pattern;

/**
 * What is new among the lines an app shows on a watched display. Lines are compared with their times taken out: a
 * chat list rewrites "5分钟前" as "6分钟前" every minute, and that is not news (12-11, 多闪: 25 of 31 notices in half an
 * hour were that). A line is news when it was not shown since the app came onto the display (rows scrolled out and
 * back, or reordered, are not), and when its time, if it has one, is not an old one (a row from the day before
 * yesterday that comes into view is not someone writing now).
 */
final class Lines {
    private static final Pattern TIME = Pattern.compile(
        "\\d+\\s*(?:秒|分钟|小时|天|周|个月|年)前"
        + "|刚刚|昨天|前天|今天|星期[一二三四五六日天]|周[一二三四五六日天]"
        + "|\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2}日?|\\d{1,2}月\\d{1,2}日|\\d{1,2}[-/]\\d{1,2}"
        + "|(?:上午|下午|晚上|凌晨|中午)?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:AM|PM|am|pm)?"
        + "|(?i:\\b\\d+\\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?|mo|months?|y|yr|years?)\\s+ago|\\bjust now\\b|\\bnow\\b|\\byesterday\\b)");
    private static final Pattern FRESH = Pattern.compile(
        "刚刚|\\d+\\s*(?:秒|分钟|小时)前|\\d{1,2}:\\d{2}|(?i:\\bjust now\\b|\\bnow\\b|\\b\\d+\\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\\s+ago)");
    private static final Pattern OLD = Pattern.compile(
        "昨天|前天|\\d+\\s*(?:天|周|个月|年)前|\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2}|\\d{1,2}月\\d{1,2}日|(?i:\\byesterday\\b|\\b\\d+\\s*(?:d|days?|w|wk|weeks?|mo|months?|y|yr|years?)\\s+ago)");
    private static final Pattern EMPTY = Pattern.compile("[\\s·•,，.。:：\\-]*");
    private static final int KEEP = 2000;

    /** The line without its times; "" when it is nothing else. */
    static String key(String line) {
        String k = TIME.matcher(line).replaceAll("·").trim();
        return EMPTY.matcher(k).matches() ? "" : k;
    }

    /** A line whose only time is an old one. */
    static boolean old(String line) {
        return OLD.matcher(line).find() && !FRESH.matcher(line).find();
    }

    private final LinkedHashSet<String> seen = new LinkedHashSet<>();

    /** What the app shows when it comes onto the display: none of it is news. */
    void rebase(List<String> now) {
        seen.clear();
        for (String l : now) see(key(l));
    }

    /** The lines of {@code now} that are news; all of them are seen from now on. */
    List<String> news(List<String> now) {
        List<String> out = new ArrayList<>();
        for (String l : now) {
            String k = key(l);
            if (k.isEmpty() || seen.contains(k)) continue;
            see(k);
            if (!old(l)) out.add(l);
        }
        return out;
    }

    private void see(String k) {
        if (k.isEmpty()) return;
        seen.remove(k);
        seen.add(k);
        if (seen.size() > KEEP) { Iterator<String> it = seen.iterator(); it.next(); it.remove(); }
    }
}
