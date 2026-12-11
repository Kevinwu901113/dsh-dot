// Run by test/phone-agent.test.js when a JDK is there: the watcher's diff of lines (Lines.java).
package dev.dshdot.phone;
import java.util.*;
public class LinesCheck { public static void main(String[] a) {
  List<String> before = Arrays.asList("张三", "在吗", "5分钟前", "李四 · 3小时前", "晚上吃什么 12:30", "2", "群聊A", "[图片]", "1 min ago");
  List<String> stay = Arrays.asList("张三", "在吗", "6分钟前", "李四 · 4小时前", "晚上吃什么 12:31", "2", "群聊A", "[图片]", "2 mins ago");
  List<String> news = Arrays.asList("张三", "DS48261", "刚刚", "李四 · 4小时前", "晚上吃什么 12:31", "3", "群聊A", "[图片]", "known now");
  System.out.println(Lines.added(before, stay));
  System.out.println(Lines.added(before, news));
  System.out.println(Lines.key("known") + "|" + Lines.key("周五 18:51") + "|" + Lines.key("2026-12-11") + "|" + Lines.key("下午 6:51"));
}}
