//! The lock state from the distributed notifications macOS posts when the screen locks and
//! unlocks. Apple treats their names as an implementation detail, and offers no supported way to
//! read the state. Any process can post them, so their content is never read, and a false one does
//! no more than pause or resume scheduled fetches.

use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::{AnyThread, DefinedClass, define_class, msg_send, sel};
use objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSNotificationSuspensionBehavior, NSString,
};

struct Ivars {
    on_change: Box<dyn Fn(bool)>,
}

define_class!(
    // SAFETY: `NSObject` has no subclassing requirements, and the class does not implement `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "GitThreadsScreenLockObserver"]
    #[ivars = Ivars]
    struct Observer;

    impl Observer {
        #[unsafe(method(screenLocked:))]
        fn screen_locked(&self, _notification: &NSNotification) {
            (self.ivars().on_change)(true);
        }

        #[unsafe(method(screenUnlocked:))]
        fn screen_unlocked(&self, _notification: &NSNotification) {
            (self.ivars().on_change)(false);
        }
    }
);

/// Calls `on_change` with `true` at each lock and `false` at each unlock, on the main thread, for
/// the app's life. Call it on the main thread.
pub fn watch(on_change: impl Fn(bool) + 'static) {
    let observer = Observer::alloc().set_ivars(Ivars {
        on_change: Box::new(on_change),
    });
    // SAFETY: `init` is `NSObject`'s initializer, and returns the object it was given.
    let observer: Retained<Observer> = unsafe { msg_send![super(observer), init] };
    let center = NSDistributedNotificationCenter::defaultCenter();
    for (name, selector) in [
        ("com.apple.screenIsLocked", sel!(screenLocked:)),
        ("com.apple.screenIsUnlocked", sel!(screenUnlocked:)),
    ] {
        // AppKit suspends delivery while the app is not active, and by default a notification is
        // then held back, so a lock with another app in front would be missed.
        // SAFETY: `observer` implements `selector`, which takes the notification alone.
        unsafe {
            center.addObserver_selector_name_object_suspensionBehavior(
                &observer,
                selector,
                Some(&NSString::from_str(name)),
                None,
                NSNotificationSuspensionBehavior::DeliverImmediately,
            );
        }
    }
    // The center does not keep its observers alive.
    std::mem::forget(observer);
}
