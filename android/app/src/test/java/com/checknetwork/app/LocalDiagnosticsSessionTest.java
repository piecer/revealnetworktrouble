package com.checknetwork.app;

import static org.junit.Assert.*;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.ReportRequest;
import com.checknetwork.app.core.TargetInput;
import com.checknetwork.app.state.RequestState;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner.class)
@org.robolectric.annotation.Config(sdk=35)
public final class LocalDiagnosticsSessionTest {
    @Test public void processCapacityRemainsOccupiedAfterCancelAndSessionDestruction() throws Exception {
        CountDownLatch entered=new CountDownLatch(2),release=new CountDownLatch(1);
        DiagnosticsSession first=DiagnosticsSession.create(Runnable::run),second=DiagnosticsSession.create(Runnable::run);
        DiagnosticsSession.Listener noncooperative=state->{
            if(state.phase()!=RequestState.Phase.READY)return;
            entered.countDown();
            boolean interrupted=false;
            while(true)try{release.await();break;}catch(InterruptedException ignored){interrupted=true;}
            if(interrupted)Thread.currentThread().interrupt();
        };
        first.attach(new Object(),noncooperative);second.attach(new Object(),noncooperative);
        DiagnosticsSession third=DiagnosticsSession.create(Runnable::run);
        try {
            first.start(trace());second.start(trace());
            assertTrue(entered.await(5,TimeUnit.SECONDS));
            first.cancel();first.destroy();second.cancel();second.destroy();
            third.start(trace());
            assertEquals("busy process pool must reject instead of queueing or expanding",RequestState.Phase.ERROR,third.state().phase());
            java.lang.reflect.Field field=DiagnosticsSession.class.getDeclaredField("LOCAL_EXECUTOR");field.setAccessible(true);
            java.util.concurrent.ThreadPoolExecutor pool=(java.util.concurrent.ThreadPoolExecutor)field.get(null);
            assertEquals(2,pool.getMaximumPoolSize());assertEquals(2,pool.getActiveCount());
            assertTrue(pool.getQueue() instanceof java.util.concurrent.SynchronousQueue);
            assertEquals(0,pool.getQueue().size());assertFalse(pool.isShutdown());
            release.countDown();
            long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
            while(pool.getActiveCount()!=0&&System.nanoTime()<end)Thread.sleep(2);
            assertEquals(0,pool.getActiveCount());
            CountDownLatch done=new CountDownLatch(1);
            third.attach(this,state->{if(state.phase()==RequestState.Phase.READY)done.countDown();});
            third.start(trace());assertTrue(done.await(5,TimeUnit.SECONDS));
            assertEquals(RequestState.Phase.READY,third.state().phase());
        } finally {release.countDown();first.destroy();second.destroy();third.destroy();}
    }

    private static ReportRequest trace(){return ReportRequest.topologyBuilder().addTarget(TargetInput.builder(CheckKind.TRACEROUTE,"127.0.0.1").build()).build();}

    @Test public void productionSessionWithoutConfigUsesLocalEngine() throws Exception {
        DiagnosticsSession session = DiagnosticsSession.create(Runnable::run);
        CountDownLatch completed = new CountDownLatch(1);
        session.attach(this, state -> { if (state.phase() == RequestState.Phase.READY || state.phase() == RequestState.Phase.ERROR) completed.countDown(); });
        try {
            session.start(ReportRequest.topologyBuilder().addTarget(TargetInput.builder(CheckKind.TRACEROUTE, "127.0.0.1").build()).build());
            assertTrue(completed.await(5, TimeUnit.SECONDS));
            assertEquals(RequestState.Phase.READY, session.state().phase());
            assertTrue(session.state().rawJson().orElseThrow().contains("android_device"));
            // Local traceroute now performs actual JNI probes, not an unavailable placeholder.
            com.checknetwork.app.core.Report.Result result=session.state().report().orElseThrow().results().get(0);
            assertEquals(com.checknetwork.app.core.Report.Status.HEALTHY,result.status());
            assertEquals("",result.errorCode());
            assertEquals(5,((Number)result.details().get("attempts_total")).intValue());
            assertEquals(5,((Number)result.details().get("attempts_reached")).intValue());
        } finally { session.destroy(); }
    }
}
