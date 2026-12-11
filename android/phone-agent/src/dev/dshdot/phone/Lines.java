package dev.dshdot.phone;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * What is new among the lines a display shows. A line counts as the same line when it differs only in a time, and
 * most of all a relative one: a chat list rewrites "5分钟前" as "6分钟前" every minute, and that is not news (12-11, 多闪:
 * 25 of 31 notices in half an hour were that). Times are taken out of a line before lines are compared; a line that
 * is nothing but a time is never news.
 */
final class Lines {
    private Lines() {}

    private static final Pattern TIME = Pattern.compile(
        "\\d+\\s*(?:秒|分钟|小时|天|周|个月|年)前"
        + "|刚刚|昨天|前天|今天|星期[一二三四五六日天]|周[一二三四五六日天]"
        + "|\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2}日?|\\d{1,2}月\\d{1,2}日|\\d{1,2}[-/]\\d{1,2}"
        + "|(?:上午|下午|晚上|凌晨|中午)?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:AM|PM|am|pm)?"
        + "|(?i:\\b\\d+\\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?|mo|months?|y|yr|years?)\\s+ago|\\bjust now\\b|\\bnow\\b|\\byesterday\\b)");
    private static final Pattern EMPTY = Pattern.compile("[\\s·•,，.。:：\\-]*");

    /** The line without its times; "" when it is nothing else. */
    static String key(String line) {
        String k = TIME.matcher(line).replaceAll("·").trim();
        return EMPTY.matcher(k).matches() ? "" : k;
    }

    /** The lines of {@code now} beyond those of {@code before}, counted by key: a line shown twice now and once
     *  before is one; a line whose key is "" is none. */
    static List<String> added(List<String> before, List<String> now) {
        Map<String, Integer> had = new HashMap<>();
        for (String l : before) { String k = key(l); had.put(k, had.containsKey(k) ? had.get(k) + 1 : 1); }
        List<String> out = new ArrayList<>();
        for (String l : now) {
            String k = key(l);
            if (k.isEmpty()) continue;
            Integer n = had.get(k);
            if (n != null && n > 0) had.put(k, n - 1);
            else out.add(l);
        }
        return out;
    }
}
