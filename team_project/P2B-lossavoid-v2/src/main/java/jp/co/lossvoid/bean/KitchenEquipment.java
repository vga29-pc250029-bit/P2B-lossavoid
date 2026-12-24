package jp.co.lossvoid.bean;

/** 現在の店舗で同時に使えるテボとIHの口数。 */
public record KitchenEquipment(int storeId, int teboCount, int ihCount) {}
