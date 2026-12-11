// Run by test/phone-agent.test.js when a JDK is there: what the watcher takes as news (Lines.java).
package dev.dshdot.phone;
import java.util.*;
public class LinesCheck { public static void main(String[] a) {
  Lines l = new Lines();
  l.rebase(Arrays.asList("宽,DS4826111分钟前朋友在线,", "一般路过提示词（？,未读71条消息,枫叶: 在找猫猫刚刚有群友在线,", "71", "我的仔仔,甩我张照片看看呗前天", "5 min ago"));
  // a minute later, nothing written: the times moved
  System.out.println(l.news(Arrays.asList("宽,DS4826112分钟前朋友在线,", "一般路过提示词（？,未读71条消息,枫叶: 在找猫猫1分钟前有群友在线,", "71", "6 mins ago")));
  // a row scrolled back into view, an old row coming into view, a new message, the group's count going up
  System.out.println(l.news(Arrays.asList("我的仔仔,甩我张照片看看呗前天", "阿明,上周的照片发你了昨天", "宽,DS48262刚刚朋友在线,", "一般路过提示词（？,未读72条消息,枫叶: 昨天那章刚刚有群友在线,", "72")));
  System.out.println(Lines.key("周五 18:51") + "|" + Lines.key("2026-12-11") + "|" + Lines.old("阿明,好的星期三") + "|" + Lines.old("known"));
}}
