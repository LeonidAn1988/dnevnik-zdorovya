package io.github.leonidan1988.omronbp.cgm;

/** One replaceable, text-only technical notice for the selected source. */
interface CgmNotice {
    String availability();
    String post(long expiresAt);
    boolean cancel();
}
