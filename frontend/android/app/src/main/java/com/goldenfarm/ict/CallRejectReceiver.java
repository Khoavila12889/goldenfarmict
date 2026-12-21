package com.goldenfarm.ict;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Từ chối từ notification: tắt chuông + báo server, không mở thêm giao diện. */
public class CallRejectReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String callId = intent != null ? intent.getStringExtra("gf_call_id") : null;
        String token = intent != null ? intent.getStringExtra("gf_ack_token") : null;
        IncomingCallMessagingService.stopRinging(context);
        IncomingCallMessagingService.sendCallAck(callId, token, "rejected");
    }
}
