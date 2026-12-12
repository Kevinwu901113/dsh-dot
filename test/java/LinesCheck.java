// Run by test/phone-agent.test.js when a JDK is there: what the watcher takes as news (Lines.java).
// Every name and message here is made up; only the shapes follow what a chat list shows.
package dev.dshdot.phone;
import java.util.*;
public class LinesCheck { public static void main(String[] a) {
  Lines l = new Lines();
  l.rebase(Arrays.asList("阿青,QX705111分钟前朋友在线,", "周末羽毛球（？,未读38条消息,小周: 场地订好了刚刚有群友在线,", "38", "老张,周末一起吃饭吗前天", "5 min ago"));
  // a minute later, nothing written: the times moved
  System.out.println(l.news(Arrays.asList("阿青,QX705112分钟前朋友在线,", "周末羽毛球（？,未读38条消息,小周: 场地订好了1分钟前有群友在线,", "38", "6 mins ago")));
  // a row scrolled back into view, an old row coming into view, a new message, the group's count going up
  System.out.println(l.news(Arrays.asList("老张,周末一起吃饭吗前天", "小陈,文件我放群里了昨天", "阿青,QX7052刚刚朋友在线,", "周末羽毛球（？,未读39条消息,小周: 昨天那份表刚刚有群友在线,", "39")));
  System.out.println(Lines.key("周五 18:51") + "|" + Lines.key("2026-12-11") + "|" + Lines.old("小陈,好的星期三") + "|" + Lines.old("known"));
}}
